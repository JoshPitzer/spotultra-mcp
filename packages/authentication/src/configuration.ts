import { createHash } from "node:crypto";
import { basename, isAbsolute, join } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import type { AuthenticationIdentity, AuthenticationInput } from "./types.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function configuredIdentity(input: AuthenticationInput): AuthenticationIdentity | undefined {
  const tenantId = input.tenant_id;
  const clientId = input.mode === "microsoft-cli" ? input.settings.alternative_client_id : input.client_id;
  if (!tenantId || !clientId) return undefined;
  if (!UUID.test(tenantId) || !UUID.test(clientId)) {
    throw new GatewayError("auth_configuration_invalid", "Authentication tenant and client identifiers must be UUIDs.");
  }
  let origin: URL;
  try {
    origin = new URL(input.settings.authority_origin);
  } catch {
    throw new GatewayError("auth_configuration_invalid", "Authentication authority must be an HTTPS origin.");
  }
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== "/") {
    throw new GatewayError("auth_configuration_invalid", "Authentication authority must be an HTTPS origin.");
  }
  const cache = input.settings.cache;
  if (isAbsolute(cache.directory) || cache.directory.split(/[\\/]/u).some((part) => part === ".." || part === "." || !part)) {
    throw new GatewayError("auth_configuration_invalid", "Authentication cache directory must be relative to the user-state root.");
  }
  for (const value of [cache.selection_file, cache.grants_file, cache.signal_file, cache.windows_file]) {
    if (!value || basename(value) !== value || value.includes("\\") || value === "." || value === "..") {
      throw new GatewayError("auth_configuration_invalid", "Authentication cache filenames must be simple filenames.");
    }
  }
  const authority = new URL(tenantId.toLowerCase(), origin).href;
  const partition = createHash("sha256").update(JSON.stringify([authority, clientId.toLowerCase()])).digest("hex");
  const directory = join(input.home, cache.directory, partition);
  return {
    tenantId: tenantId.toLowerCase(),
    clientId: clientId.toLowerCase(),
    authority,
    partition,
    directory,
    selectionPath: join(directory, cache.selection_file),
    grantsPath: join(directory, cache.grants_file),
  };
}

export function requireIdentity(input: AuthenticationInput): AuthenticationIdentity {
  const identity = configuredIdentity(input);
  if (!identity) throw new GatewayError("auth_configuration_required", input.settings.configuration_required_message ?? "Configure a tenant and a public-client application before signing in.");
  return identity;
}

export function scopesFor(input: AuthenticationInput, resource: string): string[] {
  if (!Object.hasOwn(input.settings.resources, resource)) {
    throw new GatewayError("auth_resource_unknown", "The requested authentication resource is not configured.");
  }
  const scopes = input.settings.resources[resource]?.scopes;
  if (!scopes?.length || scopes.some((scope) => typeof scope !== "string" || !scope)) {
    throw new GatewayError("auth_configuration_invalid", "Authentication resource scopes must be configured.");
  }
  return [...scopes];
}

export function cacheProtection(): string | null {
  if (process.platform === "darwin") return "keychain";
  if (process.platform === "win32") return "dpapi-current-user";
  return null;
}
