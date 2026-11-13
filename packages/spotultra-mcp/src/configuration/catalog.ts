import { GatewayError, type UpstreamDefinition } from "@spotultra/gateway-core";
import type { RuntimeSettings, UserProfile } from "./types.js";

function admitEndpoint(server: UpstreamDefinition, settings: RuntimeSettings): void {
  let endpoint: URL;
  try {
    endpoint = new URL(server.endpoint);
  } catch {
    throw new GatewayError("upstream_definition_invalid", "An upstream endpoint is invalid.");
  }
  const allowed = server.resource === null
    ? settings.endpoint_policy.public_origins
    : settings.endpoint_policy.resources[server.resource];
  const prefixes = settings.endpoint_policy.paths[endpoint.origin];
  if (server.kind !== "microsoft" || endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !allowed?.includes(endpoint.origin) || !prefixes?.some((prefix) => prefix.endsWith("/") ? endpoint.pathname.startsWith(prefix) : endpoint.pathname === prefix)) {
    throw new GatewayError("upstream_endpoint_refused", "An upstream endpoint does not match the maintained Microsoft resource policy.");
  }
  const placeholders = [...server.endpoint.matchAll(/\{([^}]+)\}/gu)].map((entry) => entry[1]);
  if (placeholders.some((key) => key === undefined || !server.context.includes(key)) || server.context.some((key) => !placeholders.includes(key))) {
    throw new GatewayError("upstream_definition_invalid", "Upstream context fields do not match the endpoint template.");
  }
}

export function composeCatalog(shipped: readonly UpstreamDefinition[], profile: UserProfile, settings: RuntimeSettings): readonly UpstreamDefinition[] {
  const entries = [
    ...shipped.map((entry) => ({ ...entry, source: "shipped" as const })),
    ...(profile.additional_servers ?? []).map((entry) => ({ ...entry, source: "user" as const })),
  ];
  const identities = new Set<string>();
  for (const entry of entries) {
    if (identities.has(entry.id)) throw new GatewayError("upstream_id_conflict", "An upstream identifier is declared more than once.");
    identities.add(entry.id);
    admitEndpoint(entry, settings);
  }
  for (const id of profile.disabled_servers ?? []) {
    if (!identities.has(id) && !Object.values(settings.authored_servers).some((entry) => entry.id === id)) throw new GatewayError("upstream_unknown", "A disabled upstream identifier is not registered.");
  }
  const disabled = new Set(profile.disabled_servers ?? []);
  return Object.freeze(entries.filter((entry) => !disabled.has(entry.id)).map((entry) => Object.freeze(entry)));
}
