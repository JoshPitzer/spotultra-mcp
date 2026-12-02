import { GatewayError, isObject, type CredentialProvider, type ResolvedUpstream } from "@spotultra/gateway-core";
import { streamableHttpConfig } from "@spotultra/upstream-mcp";
import { fill, fillContext } from "../configuration/text.js";
import type { EndpointDiscoverySettings, RuntimeSettings } from "../configuration/types.js";
import { compositionConfig } from "./config.js";

const failures = compositionConfig.errors.discovery;
const secure = streamableHttpConfig.http.protocols.microsoft;

type Failure = { readonly code: string; readonly message: string };
type Entry = Record<string, unknown>;

interface Found {
  readonly target: ResolvedUpstream;
  readonly expires: number;
}

interface Answer {
  readonly url: unknown;
  readonly audience: unknown;
}

export interface EndpointDiscovery {
  resolve(target: ResolvedUpstream, signal?: AbortSignal): Promise<ResolvedUpstream>;
  forget(target: ResolvedUpstream): void;
}

function refusal(failure: Failure, values: Readonly<Record<string, string>>): GatewayError {
  return new GatewayError(failure.code, fill(failure.message, values));
}

function encoded(context: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(context).map(([key, value]) => [key, encodeURIComponent(value)]));
}

function entries(value: unknown): readonly Entry[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

function lowered(value: unknown): string | undefined {
  return typeof value === "string" ? value.toLowerCase() : undefined;
}

function answerFor(body: unknown, settings: EndpointDiscoverySettings, item: string): Answer | undefined {
  const { members } = settings;
  if (!isObject(body)) return undefined;
  const record = entries(body[members.items]).find((entry) => lowered(entry[members.id]) === item.toLowerCase());
  const engine = record === undefined ? undefined : entries(record[members.engines]).find((entry) => entry[members.name] === settings.engine);
  const server = engine === undefined ? undefined : entries(engine[members.servers]).find((entry) => entry[members.name] === settings.server);
  if (server === undefined) return undefined;
  const auth = server[members.auth];
  return { url: server[members.url], audience: isObject(auth) ? auth[members.audience] : undefined };
}

function admitted(answer: Answer, settings: EndpointDiscoverySettings, context: Readonly<Record<string, string>>, origins: readonly RegExp[]): string | undefined {
  if (typeof answer.url !== "string" || answer.audience !== settings.audience || !URL.canParse(answer.url)) return undefined;
  const endpoint = new URL(answer.url);
  const path = fillContext(settings.path, encoded(context));
  const parts = endpoint.username || endpoint.password || endpoint.search || endpoint.hash;
  if (endpoint.protocol !== secure || parts || !origins.some((origin) => origin.test(endpoint.origin)) || endpoint.pathname.toLowerCase() !== path.toLowerCase()) return undefined;
  return endpoint.href;
}

async function lookup(target: ResolvedUpstream, settings: EndpointDiscoverySettings, transport: RuntimeSettings["upstream_transport"], credentials: CredentialProvider, signal?: AbortSignal): Promise<unknown> {
  const values = { server: target.definition.name };
  const token = await credentials.acquire(settings.resource, signal);
  const deadline = AbortSignal.any([AbortSignal.timeout(settings.timeout_ms), ...(signal === undefined ? [] : [signal])]);
  let bytes: ArrayBuffer;
  try {
    const response = await fetch(fillContext(settings.request, encoded(target.context)), {
      headers: { ...settings.headers, [transport.authorization_header]: transport.authorization_prefix + token },
      redirect: transport.request.redirect,
      credentials: transport.request.credentials,
      signal: deadline,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw refusal(failures.failed, { ...values, status: String(response.status) });
    }
    bytes = await response.arrayBuffer();
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    signal?.throwIfAborted();
    throw refusal(failures.unavailable, values);
  }
  if (bytes.byteLength > settings.max_bytes) throw refusal(failures.unavailable, values);
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw refusal(failures.unavailable, values);
  }
}

export function createEndpointDiscovery(input: { readonly settings: RuntimeSettings; readonly credentials: CredentialProvider; readonly connection_key: string }): EndpointDiscovery {
  const found = new Map<string, Found>();
  const origins = new Map(Object.entries(input.settings.endpoint_discovery).map(([key, settings]) => [key, settings.origins.map((origin) => new RegExp(origin.source, origin.flags))]));
  return {
    async resolve(target, signal) {
      const key = target.definition.discovery;
      if (key === undefined) return target;
      const cached = found.get(target.connection_key);
      if (cached !== undefined && cached.expires > Date.now()) return cached.target;
      const settings = input.settings.endpoint_discovery[key]!;
      const values = { server: target.definition.name };
      const answer = answerFor(await lookup(target, settings, input.settings.upstream_transport, input.credentials, signal), settings, target.context[settings.item] ?? "");
      if (answer === undefined) throw refusal(failures.no_endpoint, values);
      const endpoint = admitted(answer, settings, target.context, origins.get(key) ?? []);
      if (endpoint === undefined) throw refusal(failures.refused, values);
      const resolved = { ...target, endpoint, connection_key: fill(input.connection_key, { key: target.connection_key, endpoint }) };
      found.set(target.connection_key, { target: resolved, expires: Date.now() + settings.cache_ms });
      return resolved;
    },
    forget(target) {
      found.delete(target.connection_key);
    },
  };
}
