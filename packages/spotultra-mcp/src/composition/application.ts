import { createAuthentication, createApplicationAuthentication, type Authentication } from "@spotultra/authentication";
import { randomBytes } from "node:crypto";
import { contractsConfig, createGateway, GatewayError, type Gateway, type JsonObject, type ResolvedUpstream, type UpstreamDefinition, type UpstreamProvider } from "@spotultra/gateway-core";
import { createUpstreamProvider, lifecycleConfig } from "@spotultra/upstream-mcp";
import { apiOperationsServer } from "@spotultra/server-api-operations";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { spoolFolder } from "../data/setup.js";
import { createDiagnosticStore } from "../data/diagnostics.js";
import { createSpool, expandSpooled, type Spool } from "../data/spool.js";
import { corpusAvailable, corpusCommit } from "../data/corpus.js";
import { fill } from "../configuration/text.js";
import { dataLocationState, dataStatus, downloadsNotice } from "../data/status.js";
import { hostingConfig } from "../hosting/config.js";
import { cliServer } from "@spotultra/server-cli";
import { operationalStatus, statusReport } from "../onboarding/state.js";
import { clientWaitLimit, type AuthoredServerPackage } from "./authored.js";
import { createAuthoredCredentialAdapter } from "../credentials/authored.js";
import { compositionConfig } from "./config.js";
import { dataConfig } from "../data/config.js";
import { configurationConfig } from "../configuration/config.js";
import { endpointFolder } from "../data/endpoints.js";
import { cliNotice } from "../instructions/cli.js";
import { cliRegistration } from "../data/cli-registration.js";
import type { RegisteredCli } from "../data/cli-types.js";
import { openDirectEndpoint, type DirectEndpoint } from "./direct.js";
import { createEndpointDiscovery } from "./discovery.js";
import { corpusInspector } from "./corpus.js";
import { createHostedServerStarter, type HostedServer } from "./hosted.js";

export { corpusInspector } from "./corpus.js";

const { codes, readiness_cancelled: readinessCancelled } = compositionConfig.errors;
const abortEvent = contractsConfig.platform.events.abort;

export interface Application {
  readonly gateway: Gateway;
  readonly authentication: Authentication;
  readonly instructions: string;
  readonly registeredCli?: RegisteredCli;
  readonly spool?: Spool;
  status(): Promise<JsonObject>;
  identify(client: string | undefined): void;
  close(): Promise<void>;
}

const serverPackages: readonly AuthoredServerPackage[] = [apiOperationsServer, cliServer];

export function createLocalAuthentication(configuration: ApplicationConfiguration): Authentication {
  const { mode, tenant_id, client_id } = configuration.authentication;
  return createAuthentication({ home: configuration.home, mode, ...(tenant_id === undefined ? {} : { tenant_id }), ...(client_id === undefined ? {} : { client_id }), settings: configuration.sign_in.settings, consent_scopes: configuration.sign_in.consent_scopes });
}

async function waiting<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const cancelled = (): GatewayError => new GatewayError(lifecycleConfig.errors.codes.cancelled, readinessCancelled.message);
  if (signal.aborted) {
    void promise.catch(() => undefined);
    throw cancelled();
  }
  let abort: (() => void) | undefined;
  const cancellation = new Promise<never>((_resolve, reject) => {
    abort = () => reject(cancelled());
    signal.addEventListener(abortEvent, abort, { once: true });
  });
  try { return await Promise.race([promise, cancellation]); }
  finally { if (abort) signal.removeEventListener(abortEvent, abort); }
}

async function restartKey(configuration: ApplicationConfiguration, signIn: JsonObject): Promise<string> {
  return JSON.stringify([configuration.authentication, configuration.data_home ?? null, configuration.corpus_root ?? null, await corpusAvailable(configuration), await corpusCommit(configuration), signIn.account_selected ?? null, signIn.account ?? null]);
}

export async function createApplication(configuration: ApplicationConfiguration, reload: () => Promise<ApplicationConfiguration> = async () => configuration): Promise<Application> {
  const authentication = createLocalAuthentication(configuration);
  const applicationAuthentication = createApplicationAuthentication({ settings: configuration.settings.authentication,
    ...(configuration.application_authentication === undefined ? {} : { configuration: configuration.application_authentication }) });
  const credentials = createAuthoredCredentialAdapter({ authentication, applicationAuthentication, configuration });
  const composition = configuration.settings.authored_composition;
  const failures = composition.errors;
  const hostSettings = configuration.settings.authored_host;
  const directSettings = configuration.settings.direct_host;
  const transportSettings = configuration.settings.upstream_transport;
  let clientName: string | undefined;
  const waitLimit = clientWaitLimit(composition.client_wait_ms, () => clientName);
  const hostWire = { admitted_hosts: configuration.settings.endpoint_policy.private_hosts, endpoint: composition.endpoint, authorization_header: transportSettings.authorization_header, authorization_prefix: transportSettings.authorization_prefix };
  const hosted = new Map<string, HostedServer>();
  const spool = configuration.data_home === undefined ? undefined : createSpool(spoolFolder(configuration.data_home, configuration.settings.data), configuration.settings.stdio.spool.check_max_bytes);
  for (const selected of serverPackages) {
    const metadata = configuration.settings.authored_servers[selected.key];
    if (metadata !== undefined && !configuration.profile.disabled_servers?.includes(metadata.id)) hosted.set(metadata.id, { package: selected, metadata });
  }
  const definitions: UpstreamDefinition[] = [...configuration.definitions];
  const notice = downloadsNotice(configuration, await dataLocationState(configuration));
  const registration = await cliRegistration(configuration);
  const registeredCli = registration.state === "registered" ? registration.cli : undefined;
  const lineEnd = configurationConfig.files.line_end;
  const instructions = registeredCli === undefined ? configuration.settings.instructions
    : cliNotice(registeredCli) + lineEnd + lineEnd + configuration.settings.instructions;
  const startedWith = await restartKey(configuration, await authentication.status().catch(() => ({})));
  const status = async (): Promise<JsonObject> => {
    const current = await reload();
    const report = await statusReport(current, createLocalAuthentication(current), corpusInspector);
    const changed = await restartKey(current, report.authentication as JsonObject) !== startedWith;
    return operationalStatus(current, report, changed);
  };
  const unboundEndpoint = fill(composition.endpoint, { hostname: hostSettings.hostname, port: composition.unbound_port, path: hostSettings.path });
  for (const { package: selected, metadata } of hosted.values()) {
    if ("gateway" in metadata) continue;
    const sharesDownloads = Object.values(selected.takes.roots).includes(composition.shared_downloads_root);
    definitions.push({ ...metadata, requirements: sharesDownloads ? [...metadata.requirements, notice] : [...metadata.requirements], source: composition.source, kind: configuration.settings.upstream_transport.private_kind, endpoint: unboundEndpoint, resource: null, context: [], ...(selected.search_tool === undefined ? {} : { search_tool: selected.search_tool }) });
  }
  let stopped = false;
  let closing: Promise<void> | undefined;
  const refusal = (error: { readonly code: string; readonly message: string }): GatewayError => new GatewayError(error.code, error.message);

  async function dataRequired(): Promise<GatewayError | undefined> {
    const location = await dataLocationState(configuration);
    return location.state === dataConfig.status.states.ready ? undefined : new GatewayError(codes.data_folder_required, String(dataStatus(configuration, location).next_step));
  }

  const start = createHostedServerStarter({ configuration, credentials, stopped: () => stopped, dataRequired, waitLimit, spool, hostWire, credential });

  const client = createUpstreamProvider({
    identity: configuration.identity,
    credentials: authentication,
    limits: configuration.settings.upstream_limits,
    transport: configuration.settings.upstream_transport,
    allowed_origins: [...new Set([...Object.values(configuration.settings.endpoint_policy.resources).flat(), ...configuration.settings.endpoint_policy.public_origins])],
    allowed_origin_patterns: Object.values(configuration.settings.endpoint_discovery).flatMap((entry) => entry.origins),
    allowed_loopback_hosts: configuration.settings.endpoint_policy.private_hosts,
    ...(spool === undefined ? {} : { private_headers: (): Readonly<Record<string, string>> => {
      const scope = spool.current();
      return scope === undefined ? {} : { [hostingConfig.http.headers.call]: scope.id };
    } }),
    async authorize_private_request(target) {
      const started = hosted.get(target.definition.id)?.started;
      if (started === undefined || target.endpoint !== started.host.endpoint) throw refusal(failures.no_authority);
      return started.credential;
    },
  });

  const discovery = createEndpointDiscovery({ settings: configuration.settings, credentials: authentication, connection_key: composition.connection_key });

  async function selectedTarget(target: ResolvedUpstream, signal?: AbortSignal): Promise<ResolvedUpstream> {
    if (stopped) throw refusal(failures.closing);
    if (target.definition.kind !== configuration.settings.upstream_transport.private_kind) return discovery.resolve(target, signal);
    const entry = hosted.get(target.definition.id);
    if (entry === undefined) throw refusal(failures.no_factory);
    const deadline = AbortSignal.any([AbortSignal.timeout(configuration.settings.upstream_limits.connect_timeout_ms), ...(signal ? [signal] : [])]);
    const ready = await waiting(start(entry), deadline);
    return { definition: { ...target.definition, endpoint: ready.host.endpoint }, context: target.context, endpoint: ready.host.endpoint, connection_key: fill(composition.connection_key, { key: target.connection_key, endpoint: ready.host.endpoint }) };
  }

  async function rediscovered<T>(target: ResolvedUpstream, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      discovery.forget(target);
      throw error;
    }
  }

  async function argumentsFor(target: ResolvedUpstream, tool: string, input: JsonObject): Promise<JsonObject> {
    if (spool === undefined) return input;
    const selected = hosted.get(target.definition.id)?.package;
    const member = selected !== undefined && Object.values(selected.takes.roots).includes(composition.spool_root) ? selected.spooled?.[tool] : undefined;
    if (member === undefined || !Object.hasOwn(input, member)) return await expandSpooled(input, spool) as JsonObject;
    const { [member]: carried, ...rest } = input;
    return { ...await expandSpooled(rest, spool) as JsonObject, [member]: carried! };
  }

  const upstream: UpstreamProvider = {
    async listTools(target, signal) { return rediscovered(target, async () => client.listTools(await selectedTarget(target, signal), signal)); },
    async callTool(target, tool, input, signal, definition) { return rediscovered(target, async () => client.callTool(await selectedTarget(target, signal), tool, await argumentsFor(target, tool, input), signal, definition)); },
    async close() {
      stopped = true;
      const pending = [...hosted.values()].flatMap((entry) => entry.initializing === undefined ? [] : [entry.initializing.then(() => undefined, () => undefined)]);
      const outcomes = await Promise.allSettled([client.close(), ...pending]);
      for (const entry of hosted.values()) {
        if (entry.started !== undefined) outcomes.push(...await Promise.allSettled([entry.started.server.close(), entry.started.host.close()]));
        delete entry.started;
        delete entry.initializing;
      }
      const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === composition.failed_outcome);
      if (rejected.length) throw new AggregateError(rejected.map((failure) => failure.reason), failures.close_incomplete.message);
    },
  };
  function credential(): string {
    return randomBytes(composition.credential_bytes).toString(composition.credential_encoding as BufferEncoding);
  }

  function unopened(entry: HostedServer, error: unknown): void {
    const failure = failures.direct_unavailable;
    const message = fill(failure.message, { server: entry.metadata.id, reason: error instanceof Error ? error.message : String(error) });
    process.stderr.write(`${JSON.stringify({ error: { code: failure.code, message } })}${configurationConfig.files.line_end}`);
  }

  async function openDirects(): Promise<DirectEndpoint[]> {
    const location = await dataLocationState(configuration);
    if (location.state !== dataConfig.status.states.ready || location.data_root === undefined) return [];
    const opened: DirectEndpoint[] = [];
    for (const entry of hosted.values()) {
      if (!directSettings.servers.includes(entry.package.key)) continue;
      try {
        opened.push(await openDirectEndpoint({
          folder: endpointFolder(location.data_root, configuration.settings.data, entry.package.key),
          credential: credential(),
          settings: directSettings,
          wire: hostWire,
          createServer() {
            const started = entry.started;
            if (started === undefined) throw refusal(failures.closing);
            return started.server.createServer();
          },
          async ready(signal) {
            const refused = await dataRequired();
            if (refused !== undefined) throw refused;
            await waiting(start(entry), signal);
          },
        }));
      } catch (error) {
        unopened(entry, error);
      }
    }
    return opened;
  }

  try {
    const inner = createGateway({ definitions, limits: configuration.settings.gateway_limits, upstream, diagnostics: createDiagnosticStore(configuration), ...(spool === undefined ? {} : { spooled: spool }) });
    const gateway: Gateway = {
      async execute(request, signal) {
        const refused = await dataRequired();
        if (refused !== undefined) throw refused;
        return inner.execute(request, signal);
      },
    };
    const directs = await openDirects();
    const close = (): Promise<void> => {
      closing ??= Promise.allSettled(directs.map((direct) => direct.close())).then(() => upstream.close());
      return closing;
    };
    const identify = (client: string | undefined): void => { clientName = client; };
    return { gateway, authentication, instructions, ...(registeredCli === undefined ? {} : { registeredCli }), ...(spool === undefined ? {} : { spool }), status, identify, close };
  } catch (error) {
    await upstream.close();
    throw error;
  }
}
