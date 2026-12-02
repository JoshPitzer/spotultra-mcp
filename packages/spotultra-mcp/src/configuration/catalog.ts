import { GatewayError, type UpstreamDefinition } from "@spotultra/gateway-core";
import { streamableHttpConfig } from "@spotultra/upstream-mcp";
import { configurationConfig } from "./config.js";
import type { RuntimeSettings, UserProfile } from "./types.js";

const { catalog, errors } = configurationConfig;
const upstreamHttp = streamableHttpConfig.http;
const upstreamCodes = streamableHttpConfig.errors.codes;
const placeholder = new RegExp(catalog.placeholder.source, catalog.placeholder.flags);

function admitEndpoint(server: UpstreamDefinition, settings: RuntimeSettings): void {
  let endpoint: URL;
  try {
    endpoint = new URL(server.endpoint);
  } catch {
    throw new GatewayError(errors.endpoint_invalid.code, errors.endpoint_invalid.message);
  }
  const allowed = server.resource === null
    ? settings.endpoint_policy.public_origins
    : settings.endpoint_policy.resources[server.resource];
  const prefixes = settings.endpoint_policy.paths[endpoint.origin];
  if (server.kind !== upstreamHttp.kinds.microsoft || endpoint.protocol !== upstreamHttp.protocols.microsoft || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !allowed?.includes(endpoint.origin) || !prefixes?.some((prefix) => prefix.endsWith(catalog.prefix_marker) ? endpoint.pathname.startsWith(prefix) : endpoint.pathname === prefix)) {
    throw new GatewayError(upstreamCodes.endpoint_refused, errors.endpoint_refused.message);
  }
  const placeholders = [...server.endpoint.matchAll(placeholder)].map((entry) => entry[1]);
  if (placeholders.some((key) => key === undefined || !server.context.includes(key)) || server.context.some((key) => !placeholders.includes(key))) {
    throw new GatewayError(errors.context_mismatch.code, errors.context_mismatch.message);
  }
}

function admitDiscovery(server: UpstreamDefinition, settings: RuntimeSettings): void {
  if (server.discovery === undefined) return;
  const discovery = Object.hasOwn(settings.endpoint_discovery, server.discovery) ? settings.endpoint_discovery[server.discovery] : undefined;
  const named = discovery === undefined ? [] : [...discovery.request.matchAll(placeholder), ...discovery.path.matchAll(placeholder)].map((entry) => entry[1]);
  if (server.source !== settings.authored_composition.source || discovery === undefined || discovery.resource !== server.resource || named.some((key) => key === undefined || !server.context.includes(key)) || !server.context.includes(discovery.item)) {
    throw new GatewayError(errors.discovery_invalid.code, errors.discovery_invalid.message);
  }
}

export function composeCatalog(shipped: readonly UpstreamDefinition[], profile: UserProfile, settings: RuntimeSettings): readonly UpstreamDefinition[] {
  const entries = [
    ...shipped.map((entry) => ({ ...entry, source: settings.authored_composition.source })),
    ...(profile.additional_servers ?? []).map((entry) => ({ ...entry, source: catalog.user_source as NonNullable<UpstreamDefinition["source"]> })),
  ];
  const identities = new Set<string>();
  for (const entry of entries) {
    if (identities.has(entry.id)) throw new GatewayError(errors.id_repeated.code, errors.id_repeated.message);
    identities.add(entry.id);
    admitEndpoint(entry, settings);
    admitDiscovery(entry, settings);
  }
  for (const id of profile.disabled_servers ?? []) {
    if (!identities.has(id) && !Object.values(settings.authored_servers).some((entry) => entry.id === id)) throw new GatewayError(errors.disabled_unknown.code, errors.disabled_unknown.message);
  }
  const disabled = new Set(profile.disabled_servers ?? []);
  return Object.freeze(entries.filter((entry) => !disabled.has(entry.id)).map((entry) => Object.freeze(entry)));
}
