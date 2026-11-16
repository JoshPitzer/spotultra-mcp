import { createAuthentication, createApplicationAuthentication, type Authentication } from "@spotultra/authentication";
import { randomBytes } from "node:crypto";
import { createGateway, GatewayError, type Gateway, type JsonObject, type ResolvedUpstream, type UpstreamDefinition, type UpstreamProvider } from "@spotultra/gateway-core";
import { createUpstreamProvider } from "@spotultra/upstream-mcp";
import { ApiOperationsError, corpusChange, corpusContent, corpusIndexFile, corpusRevision, createApiOperationsRuntime, createApiOperationsServer, inspectCorpus, type ApiOperationsRuntime, type InvocationContext } from "@spotultra/server-api-operations";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { availableDataPaths } from "../data/setup.js";
import { corpusAvailable, corpusCommit, corpusInstallStep, type CorpusInspector } from "../data/corpus.js";
import { fill } from "../configuration/text.js";
import { programFor } from "../instructions/pages.js";
import { dataLocationState, dataStatus, downloadsNotice } from "../data/status.js";
import { hostPrivateServer, type PrivateServerHandle } from "../hosting/private-http.js";
import { lookupScopes, operationalStatus, statusReport } from "../onboarding/state.js";

export interface Application {
  readonly gateway: Gateway;
  readonly authentication: Authentication;
  readonly instructions: string;
  status(): Promise<JsonObject>;
  close(): Promise<void>;
}

interface StartedServer {
  readonly runtime: ApiOperationsRuntime;
  readonly host: PrivateServerHandle;
  readonly credential: string;
}

export function createLocalAuthentication(configuration: ApplicationConfiguration): Authentication {
  const { mode, tenant_id, client_id } = configuration.authentication;
  return createAuthentication({ home: configuration.home, mode, ...(tenant_id === undefined ? {} : { tenant_id }), ...(client_id === undefined ? {} : { client_id }), settings: configuration.sign_in.settings, consent_scopes: configuration.sign_in.consent_scopes });
}

function apiError(error: unknown): never {
  if (error instanceof GatewayError) throw new ApiOperationsError(error.code, error.message);
  throw new ApiOperationsError("auth_unavailable", "The selected Microsoft identity could not be established.");
}

async function waiting<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const cancelled = (): GatewayError => new GatewayError("upstream_cancelled", "Private server readiness was cancelled or exceeded its time limit.");
  if (signal.aborted) {
    void promise.catch(() => undefined);
    throw cancelled();
  }
  let abort: (() => void) | undefined;
  const cancellation = new Promise<never>((_resolve, reject) => {
    abort = () => reject(cancelled());
    signal.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([promise, cancellation]); }
  finally { if (abort) signal.removeEventListener("abort", abort); }
}

export const corpusInspector: CorpusInspector = Object.freeze({ index_file: corpusIndexFile(), content: corpusContent, inspect: inspectCorpus, revision: corpusRevision, change: corpusChange });

async function restartKey(configuration: ApplicationConfiguration, signIn: JsonObject): Promise<string> {
  return JSON.stringify([configuration.authentication, configuration.data_home ?? null, configuration.corpus_root ?? null, await corpusAvailable(configuration), await corpusCommit(configuration), signIn.account_selected ?? null, signIn.account ?? null]);
}

export async function createApplication(configuration: ApplicationConfiguration, reload: () => Promise<ApplicationConfiguration> = async () => configuration): Promise<Application> {
  const authentication = createLocalAuthentication(configuration);
  const applicationAuthentication = createApplicationAuthentication({ settings: configuration.settings.authentication,
    ...(configuration.application_authentication === undefined ? {} : { configuration: configuration.application_authentication }) });
  const namespace = "api-operations";
  const metadata = configuration.settings.authored_servers[namespace];
  const enabled = metadata !== undefined && !configuration.profile.disabled_servers?.includes(metadata.id);
  const definitions: UpstreamDefinition[] = [...configuration.definitions];
  const notice = downloadsNotice(configuration, await dataLocationState(configuration));
  const instructions = configuration.settings.instructions;
  const startedWith = await restartKey(configuration, await authentication.status().catch(() => ({})));
  const status = async (): Promise<JsonObject> => {
    const current = await reload();
    const report = await statusReport(current, createLocalAuthentication(current), corpusInspector);
    const changed = await restartKey(current, report.authentication as JsonObject) !== startedWith;
    return operationalStatus(current, report, changed);
  };
  if (enabled) definitions.push({ ...metadata, requirements: [...metadata.requirements, notice], source: "shipped", kind: "spotultra", endpoint: `http://${configuration.settings.authored_host.hostname}:0${configuration.settings.authored_host.path}`, resource: null, context: [] });
  let initializing: Promise<StartedServer> | undefined;
  let started: StartedServer | undefined;
  let closing: Promise<void> | undefined;
  let stopped = false;

  const invocation = async (signal?: AbortSignal): Promise<InvocationContext> => {
    try { return await authentication.context(signal); }
    catch (error) { return apiError(error); }
  };

  async function dataRequired(): Promise<GatewayError | undefined> {
    const location = await dataLocationState(configuration);
    return location.state === "ready" ? undefined : new GatewayError("data_folder_required", String(dataStatus(configuration, location).next_step));
  }

  async function start(): Promise<StartedServer> {
    if (stopped) throw new GatewayError("gateway_closed", "The application is closing.");
    if (!enabled) throw new GatewayError("upstream_unknown", "The authored server is not enabled.");
    const corpusRoot = configuration.corpus_root;
    const corpusMessages = configuration.settings.corpus.messages;
    if (corpusRoot === undefined || configuration.corpus_source === "installed" && !await corpusAvailable(configuration)) {
      throw new GatewayError("corpus_root_unconfigured", corpusInstallStep(configuration, programFor(configuration)));
    }
    if (!await corpusAvailable(configuration)) {
      throw new GatewayError("corpus_root_missing", fill(corpusMessages.root_missing, { path: corpusRoot, source: configuration.settings.corpus.sources[configuration.corpus_source ?? "option"] }));
    }
    initializing ??= (async () => {
      let runtime: ApiOperationsRuntime | undefined;
      let host: PrivateServerHandle | undefined;
      try {
        const paths = await availableDataPaths(configuration.data_home, namespace, configuration.settings.data);
        if (paths === undefined) throw await dataRequired() ?? new GatewayError("data_folder_required", configuration.settings.data_messages.home_required);
        runtime = await createApiOperationsRuntime({
          corpus_root: corpusRoot,
          user_root: paths.user,
          downloads_root: paths.downloads,
          ...(configuration.data_home === undefined ? {} : { files_root: configuration.data_home }),
          invocation,
          credentials: {
            async acquire(resource, context, signal) {
              const current = await invocation(signal);
              if (current.tenant_id !== context.tenant_id || current.account_id !== context.account_id) throw new ApiOperationsError("auth_account_changed", "The selected Microsoft account changed. Restart the gateway before executing again.");
              let token: string;
              try { token = await authentication.acquire(resource, signal); }
              catch (error) { return apiError(error); }
              const after = await invocation(signal);
              if (after.tenant_id !== context.tenant_id || after.account_id !== context.account_id) throw new ApiOperationsError("auth_account_changed", "The selected Microsoft account changed during token acquisition.");
              return token;
            },
            async granted(resource, context) {
              if (configuration.sign_in.consent_scopes.length === 0) return undefined;
              const current = await invocation();
              if (current.tenant_id !== context.tenant_id || current.account_id !== context.account_id) return undefined;
              return authentication.granted(resource);
            },
            async optional(resource) {
              const recorded = (await authentication.optional())[resource];
              if (resource !== configuration.settings.directory_lookup.resource) return recorded;
              const scopes = lookupScopes(configuration, recorded);
              return scopes.length ? scopes : undefined;
            },
            async acquireApplication(resource, context, signal) {
              const current = await invocation(signal);
              if (current.tenant_id !== context.tenant_id || current.account_id !== context.account_id) throw new ApiOperationsError("auth_account_changed", "The selected Microsoft account changed.");
              const application = applicationAuthentication.context();
              if (application !== undefined && application.tenant_id !== context.tenant_id) throw new ApiOperationsError("application_auth_tenant_mismatch", "Application credentials must belong to the selected account's tenant.");
              let token: string;
              try { token = await applicationAuthentication.acquire(resource, signal); }
              catch (error) { return apiError(error); }
              const after = await invocation(signal);
              if (after.tenant_id !== context.tenant_id || after.account_id !== context.account_id) throw new ApiOperationsError("auth_account_changed", "The selected Microsoft account changed during application token acquisition.");
              return token;
            },
          },
        });
        if (stopped) throw new GatewayError("gateway_closed", "The application is closing.");
        const credential = randomBytes(32).toString("hex");
        const activeRuntime = runtime;
        host = await hostPrivateServer({ createServer: () => createApiOperationsServer(activeRuntime), credential, settings: configuration.settings.authored_host });
        if (stopped) throw new GatewayError("gateway_closed", "The application is closing.");
        started = { runtime, host, credential };
        return started;
      } catch (error) {
        await Promise.allSettled([...(host ? [host.close()] : []), ...(runtime ? [runtime.close()] : [])]);
        if (error instanceof GatewayError) throw error;
        if (error instanceof ApiOperationsError) {
          throw new GatewayError("authored_server_unavailable", `The selected authored server could not start: ${error.message} Other upstreams remain available.`, { cause: error.code, corpus_root: corpusRoot });
        }
        throw new GatewayError("authored_server_unavailable", "The selected authored server could not start. Other upstreams remain available.", { cause: "private_host_unavailable" });
      }
    })().catch((error: unknown) => {
      initializing = undefined;
      throw error;
    });
    return initializing;
  }

  const client = createUpstreamProvider({
    identity: configuration.identity,
    credentials: authentication,
    limits: configuration.settings.upstream_limits,
    allowed_origins: [...new Set([...Object.values(configuration.settings.endpoint_policy.resources).flat(), ...configuration.settings.endpoint_policy.public_origins])],
    allowed_loopback_hosts: configuration.settings.endpoint_policy.private_hosts,
    async authorize_private_request(target) {
      if (!started || target.definition.id !== metadata?.id || target.endpoint !== started.host.endpoint) throw new GatewayError("upstream_private_auth_required", "No private authority is registered for this endpoint.");
      return started.credential;
    },
  });

  async function selectedTarget(target: ResolvedUpstream, signal?: AbortSignal): Promise<ResolvedUpstream> {
    if (stopped) throw new GatewayError("gateway_closed", "The application is closing.");
    if (target.definition.kind !== "spotultra") return target;
    if (target.definition.id !== metadata?.id) throw new GatewayError("upstream_unknown", "No authored factory is registered for this server.");
    const deadline = AbortSignal.any([AbortSignal.timeout(configuration.settings.upstream_limits.connect_timeout_ms), ...(signal ? [signal] : [])]);
    const ready = await waiting(start(), deadline);
    return { definition: { ...target.definition, endpoint: ready.host.endpoint }, endpoint: ready.host.endpoint, connection_key: `${target.connection_key}:${ready.host.endpoint}` };
  }

  const upstream: UpstreamProvider = {
    async listTools(target, signal) { return client.listTools(await selectedTarget(target, signal), signal); },
    async callTool(target, tool, input, signal, definition) { return client.callTool(await selectedTarget(target, signal), tool, input, signal, definition); },
    async close() {
      stopped = true;
      const pending = initializing;
      const outcomes = await Promise.allSettled([client.close(), ...(pending ? [pending.then(() => undefined, () => undefined)] : [])]);
      if (started) outcomes.push(...await Promise.allSettled([started.runtime.close(), started.host.close()]));
      started = undefined;
      initializing = undefined;
      const failures = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
      if (failures.length) throw new AggregateError(failures.map((failure) => failure.reason), "Application resources did not close completely.");
    },
  };
  try {
    const inner = createGateway({ definitions, limits: configuration.settings.gateway_limits, upstream });
    const gateway: Gateway = {
      async execute(request, signal) {
        const refusal = await dataRequired();
        if (refusal !== undefined) throw refusal;
        return inner.execute(request, signal);
      },
    };
    return { gateway, authentication, instructions, status, close() { closing ??= upstream.close(); return closing; } };
  } catch (error) {
    await upstream.close();
    throw error;
  }
}
