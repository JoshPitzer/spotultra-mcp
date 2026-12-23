import { createAuthentication, createApplicationAuthentication, type Authentication } from "@spotultra/authentication";
import { randomBytes } from "node:crypto";
import { contractsConfig, createGateway, GatewayError, type Gateway, type JsonObject, type UpstreamDefinition } from "@spotultra/gateway-core";
import { createUpstreamProvider, lifecycleConfig } from "@spotultra/upstream-mcp";
import { apiOperationsServer } from "@spotultra/server-api-operations";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { spoolFolder } from "../data/setup.js";
import { createDiagnosticStore } from "../presentation/diagnostics.js";
import { createSpool, type Spool } from "../data/spool.js";
import { corpusAvailable, corpusCommit } from "../data/corpus.js";
import { fill } from "../configuration/text.js";
import { dataLocationState } from "../data/status.js";
import { dataStatus, downloadsNotice } from "../presentation/data-status.js";
import { hostingConfig } from "../hosting/config.js";
import { cliServer } from "@spotultra/server-cli";
import { queryServer } from "@spotultra/server-query";
import type { ExposedTool } from "../shared/exposed-tool.js";
import { createOperationalStatus } from "../onboarding/operational.js";
import { clientWaitLimit, exposedTool, searchParts, type AuthoredServerPackage, type SearchParts } from "./authored.js";
import { createAuthoredCredentialAdapter } from "../credentials/authored.js";
import { compositionConfig } from "./config.js";
import { search as searchRequired } from "../server/config.js";
import { dataConfig } from "../data/config.js";
import { configurationConfig } from "../configuration/config.js";
import { endpointFolder } from "../data/endpoints.js";
import { cliNotice } from "../data/cli-notice.js";
import { cliRegistration } from "../data/cli-registration.js";
import { openDirectEndpoint, type DirectEndpoint } from "./direct.js";
import { createEndpointDiscovery } from "./discovery.js";
import { createApplicationProvider } from "./provider.js";
import { corpusInspector } from "./corpus.js";
import { createHostedServerStarter, type HostedServer } from "./hosted.js";
import { serverDirectory } from "./directory.js";
import { createUpstreamTools } from "./upstream-tools.js";


const { codes, readiness_cancelled: readinessCancelled } = compositionConfig.errors;
const abortEvent = contractsConfig.platform.events.abort;

export interface Application {
  readonly gateway: Gateway;
  readonly authentication: Authentication;
  readonly instructions: string;
  readonly dimensions_schema: JsonObject;
  readonly exposed_tools: readonly ExposedTool[];
  compactSearch(reply: JsonObject): JsonObject;
  readonly spool?: Spool;
  status(): Promise<JsonObject>;
  identify(client: string | undefined): void;
  close(): Promise<void>;
}

const serverPackages: readonly AuthoredServerPackage[] = [apiOperationsServer, cliServer, queryServer];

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
  const instructions = registeredCli === undefined ? configuration.instructions
    : [configuration.instructions, cliNotice(registeredCli)].join(configuration.settings.instructions_separator);
  const status = await createOperationalStatus({
    initial: { configuration, authentication: await authentication.status().catch(() => ({})) },
    reload, authenticate: createLocalAuthentication,
    corpus: { available: corpusAvailable, commit: corpusCommit, inspector: corpusInspector(configuration.settings) },
  });
  const unboundEndpoint = fill(composition.endpoint, { hostname: hostSettings.hostname, port: composition.unbound_port, path: hostSettings.path });
  let search: SearchParts | undefined;
  const exposedTools: ExposedTool[] = [];
  for (const { package: selected, metadata } of hosted.values()) {
    if ("gateway" in metadata) continue;
    const parts = searchParts(selected, { schema: searchRequired.search_schema_missing, compaction: searchRequired.search_compaction_missing });
    search ??= parts;
    const sharesDownloads = Object.values(selected.takes.roots).includes(composition.shared_downloads_root);
    const { exposed_as: exposedAs, instructions: _instructions, ...described } = metadata;
    if (exposedAs !== undefined) exposedTools.push(exposedTool(selected, metadata.id, exposedAs, failures.no_exposed_tool));
    definitions.push({ ...described, requirements: sharesDownloads ? [...metadata.requirements, notice] : [...metadata.requirements], source: composition.source, kind: configuration.settings.upstream_transport.private_kind, endpoint: unboundEndpoint, resource: null, context: [], ...(selected.search_tool === undefined ? {} : { search_tool: selected.search_tool }) });
  }
  if (search === undefined) throw new GatewayError(searchRequired.search_schema_missing.code, searchRequired.search_schema_missing.message);
  const { dimensions_schema: dimensionsSchema, compactSearch } = search;
  let stopped = false;
  let closing: Promise<void> | undefined;
  const refusal = (error: { readonly code: string; readonly message: string }): GatewayError => new GatewayError(error.code, error.message);

  async function dataRequired(): Promise<GatewayError | undefined> {
    const location = await dataLocationState(configuration);
    return location.state === dataConfig.status.states.ready ? undefined : new GatewayError(codes.data_folder_required, String(dataStatus(configuration, location).next_step));
  }

  async function dataReady(): Promise<void> {
    const refused = await dataRequired();
    if (refused !== undefined) throw refused;
  }

  const connection = { identity: configuration.identity, credentials: authentication, limits: configuration.settings.upstream_limits, transport: configuration.settings.upstream_transport };
  const microsoft = createUpstreamProvider({
    ...connection,
    allowed_origins: [...new Set([...Object.values(configuration.settings.endpoint_policy.resources).flat(), ...configuration.settings.endpoint_policy.public_origins])],
    allowed_origin_patterns: Object.values(configuration.settings.endpoint_discovery).flatMap((entry) => entry.origins),
    allowed_loopback_hosts: [],
  });
  const spotultra = createUpstreamProvider({
    ...connection,
    allowed_origins: [],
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

  const upstream = createApplicationProvider({ settings: configuration.settings, clients: { microsoft, spotultra }, discovery, hosted, start: (entry) => start(entry), waiting,
    stopped: () => stopped, stop: () => { stopped = true; }, spool });
  const routing = { limits: configuration.settings.gateway_limits, upstream, diagnostics: createDiagnosticStore(configuration) };
  const upstreamTools = createUpstreamTools(createGateway({ ...routing, definitions: configuration.definitions }));
  const start = createHostedServerStarter({ configuration, credentials, stopped: () => stopped, dataRequired, waitLimit, upstreamTools, spool, hostWire, credential });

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
            await dataReady();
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
    const inner = createGateway({ ...routing, definitions, directory: serverDirectory(configuration), ...(spool === undefined ? {} : { spooled: spool }) });
    const gateway: Gateway = {
      async execute(request, signal) {
        await dataReady();
        return inner.execute(request, signal);
      },
      async operations(request, signal) {
        await dataReady();
        return inner.operations(request, signal);
      },
      async search(request, signal) {
        await dataReady();
        return inner.search(request, signal);
      },
      async describe(request, signal) {
        await dataReady();
        return inner.describe(request, signal);
      },
    };
    const directs = await openDirects();
    const close = (): Promise<void> => {
      closing ??= Promise.allSettled(directs.map((direct) => direct.close())).then(() => upstream.close());
      return closing;
    };
    const identify = (client: string | undefined): void => { clientName = client; };
    return { gateway, authentication, instructions, dimensions_schema: dimensionsSchema, exposed_tools: exposedTools, compactSearch, ...(spool === undefined ? {} : { spool }), status, identify, close };
  } catch (error) {
    await upstream.close();
    throw error;
  }
}
