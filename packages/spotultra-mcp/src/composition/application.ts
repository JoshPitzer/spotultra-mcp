import { createAuthentication, createApplicationAuthentication, type Authentication } from "@spotultra/authentication";
import { randomBytes } from "node:crypto";
import { createGateway, GatewayError, type Gateway, type ResolvedUpstream, type UpstreamDefinition, type UpstreamProvider } from "@spotultra/gateway-core";
import { createUpstreamProvider } from "@spotultra/upstream-mcp";
import { ApiOperationsError, createApiOperationsRuntime, createApiOperationsServer, type ApiOperationsRuntime, type InvocationContext } from "@spotultra/server-api-operations";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { fill } from "../configuration/text.js";
import { availableDataPaths } from "../data/setup.js";
import { hostPrivateServer, type PrivateServerHandle } from "../hosting/private-http.js";

export interface Application {
  readonly gateway: Gateway;
  readonly authentication: Authentication;
  readonly instructions: string;
  close(): Promise<void>;
}

interface StartedServer {
  readonly runtime: ApiOperationsRuntime;
  readonly host: PrivateServerHandle;
  readonly credential: string;
}

export function createLocalAuthentication(configuration: ApplicationConfiguration): Authentication {
  return createAuthentication({ home: configuration.home, ...configuration.authentication, settings: configuration.settings.authentication });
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

export async function createApplication(configuration: ApplicationConfiguration): Promise<Application> {
  const authentication = createLocalAuthentication(configuration);
  const applicationAuthentication = createApplicationAuthentication({ settings: configuration.settings.authentication,
    ...(configuration.application_authentication === undefined ? {} : { configuration: configuration.application_authentication }) });
  const namespace = "api-operations";
  const metadata = configuration.settings.authored_servers[namespace];
  const enabled = metadata !== undefined && !configuration.profile.disabled_servers?.includes(metadata.id);
  const definitions: UpstreamDefinition[] = [...configuration.definitions];
  const downloads = enabled ? await availableDataPaths(configuration.data_home, namespace, configuration.settings.data).then((paths) => paths?.downloads, () => undefined) : undefined;
  const notice = downloads === undefined ? configuration.settings.downloads_notice.unavailable : fill(configuration.settings.downloads_notice.available, { downloads });
  const instructions = enabled ? `${configuration.settings.instructions} ${notice}` : configuration.settings.instructions;
  if (enabled) definitions.push({ ...metadata, requirements: [...metadata.requirements, notice], source: "shipped", kind: "spotultra", endpoint: `http://${configuration.settings.authored_host.hostname}:0${configuration.settings.authored_host.path}`, resource: null, context: [] });
  let initializing: Promise<StartedServer> | undefined;
  let started: StartedServer | undefined;
  let closing: Promise<void> | undefined;
  let stopped = false;

  const invocation = async (signal?: AbortSignal): Promise<InvocationContext> => {
    try { return await authentication.context(signal); }
    catch (error) { return apiError(error); }
  };

  async function start(): Promise<StartedServer> {
    if (stopped) throw new GatewayError("gateway_closed", "The application is closing.");
    if (!enabled) throw new GatewayError("upstream_unknown", "The authored server is not enabled.");
    const corpusRoot = configuration.corpus_root;
    if (corpusRoot === undefined) throw new GatewayError("corpus_root_unconfigured", `The API operations corpus root is not configured. Supply --corpus-root, ${configuration.settings.environment.corpus_root} or the profile corpus_root setting. Other upstreams remain available.`);
    initializing ??= (async () => {
      let runtime: ApiOperationsRuntime | undefined;
      let host: PrivateServerHandle | undefined;
      try {
        const paths = await availableDataPaths(configuration.data_home, namespace, configuration.settings.data);
        runtime = await createApiOperationsRuntime({
          corpus_root: corpusRoot,
          ...(paths === undefined ? {} : { user_root: paths.user, downloads_root: paths.downloads }),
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
        if (error instanceof GatewayError && error.code === "gateway_closed") throw error;
        const cause = error instanceof ApiOperationsError ? error.code : "private_host_unavailable";
        throw new GatewayError("authored_server_unavailable", "The selected authored server could not start. Other upstreams remain available.", { cause });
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
    const gateway = createGateway({ definitions, limits: configuration.settings.gateway_limits, upstream });
    return { gateway, authentication, instructions, close() { closing ??= upstream.close(); return closing; } };
  } catch (error) {
    await upstream.close();
    throw error;
  }
}
