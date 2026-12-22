import { GatewayError, type JsonObject, type ResolvedUpstream, type UpstreamDefinition, type UpstreamProvider } from "@spotultra/gateway-core";
import type { RuntimeSettings } from "../configuration/types.js";
import { fill } from "../configuration/text.js";
import { expandSpooled, type Spool } from "../data/spool.js";
import type { EndpointDiscovery } from "./discovery.js";
import type { HostedServer, StartedServer } from "./hosted.js";

interface ApplicationProviderInput {
  readonly settings: RuntimeSettings;
  readonly clients: Readonly<Record<UpstreamDefinition["kind"], UpstreamProvider>>;
  readonly discovery: EndpointDiscovery;
  readonly hosted: ReadonlyMap<string, HostedServer>;
  readonly start: (entry: HostedServer) => Promise<StartedServer>;
  readonly waiting: <T>(promise: Promise<T>, signal: AbortSignal) => Promise<T>;
  readonly stopped: () => boolean;
  readonly stop: () => void;
  readonly spool: Spool | undefined;
}

export function createApplicationProvider({ settings, clients, discovery, hosted, start, waiting, stopped, stop, spool }: ApplicationProviderInput): UpstreamProvider {
  const composition = settings.authored_composition;
  const failures = composition.errors;
  const refusal = (error: { readonly code: string; readonly message: string }): GatewayError => new GatewayError(error.code, error.message);

  async function selectedTarget(target: ResolvedUpstream, signal?: AbortSignal): Promise<ResolvedUpstream> {
    if (stopped()) throw refusal(failures.closing);
    if (target.definition.kind !== settings.upstream_transport.private_kind) return discovery.resolve(target, signal);
    const entry = hosted.get(target.definition.id);
    if (entry === undefined) throw refusal(failures.no_factory);
    const deadline = AbortSignal.any([AbortSignal.timeout(settings.upstream_limits.connect_timeout_ms), ...(signal ? [signal] : [])]);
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

  return {
    async listTools(target, signal) { return rediscovered(target, async () => clients[target.definition.kind].listTools(await selectedTarget(target, signal), signal)); },
    async serverInfo(target, signal) { return rediscovered(target, async () => clients[target.definition.kind].serverInfo?.(await selectedTarget(target, signal), signal)); },
    async serverInstructions(target, signal) { return rediscovered(target, async () => clients[target.definition.kind].serverInstructions?.(await selectedTarget(target, signal), signal)); },
    async callTool(target, tool, input, signal, definition) { return rediscovered(target, async () => clients[target.definition.kind].callTool(await selectedTarget(target, signal), tool, await argumentsFor(target, tool, input), signal, definition)); },
    async close() {
      stop();
      const pending = [...hosted.values()].flatMap((entry) => entry.initializing === undefined ? [] : [entry.initializing.then(() => undefined, () => undefined)]);
      const outcomes = await Promise.allSettled([...Object.values(clients).map((client) => client.close()), ...pending]);
      for (const entry of hosted.values()) {
        if (entry.started !== undefined) outcomes.push(...await Promise.allSettled([entry.started.server.close(), entry.started.host.close()]));
        delete entry.started;
        delete entry.initializing;
      }
      const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === composition.failed_outcome);
      if (rejected.length) throw new AggregateError(rejected.map((failure) => failure.reason), failures.close_incomplete.message);
    },
  };
}
