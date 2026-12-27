import { createHash, type BinaryToTextEncoding } from "node:crypto";
import { basename, isAbsolute, join } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import { authenticationConfig } from "./config.js";
import { refusal } from "./errors.js";
import type { AuthenticationIdentity, AuthenticationInput } from "./types.js";

const { errors, files, patterns, platforms } = authenticationConfig;
const { azure_cli, microsoft_cli } = authenticationConfig.login.modes;
const UUID = new RegExp(patterns.uuid.source, patterns.uuid.flags);
const pathSeparators = new RegExp(patterns.path_separators.source, patterns.path_separators.flags);

export function configuredIdentity(input: AuthenticationInput): AuthenticationIdentity | undefined {
  const tenantId = input.tenant_id;
  const clientId = input.mode === microsoft_cli || input.mode === azure_cli ? input.settings.alternative_client_id : input.client_id;
  if (!tenantId || !clientId) return undefined;
  if (!UUID.test(tenantId) || !UUID.test(clientId)) {
    throw refusal(errors.identifiers_invalid);
  }
  let origin: URL;
  try {
    origin = new URL(input.settings.authority_origin);
  } catch {
    throw refusal(errors.authority_invalid);
  }
  if (origin.protocol !== authenticationConfig.authority.protocol || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== authenticationConfig.authority.root_path) {
    throw refusal(errors.authority_invalid);
  }
  const cache = input.settings.cache;
  if (isAbsolute(cache.directory) || cache.directory.split(pathSeparators).some((part) => part === files.parent_segment || part === files.current_segment || !part)) {
    throw refusal(errors.cache_directory_invalid);
  }
  for (const value of [cache.selection_file, cache.grants_file, cache.signal_file, cache.windows_file]) {
    if (!value || basename(value) !== value || value.includes(files.windows_separator) || value === files.current_segment || value === files.parent_segment) {
      throw refusal(errors.cache_file_invalid);
    }
  }
  const authority = new URL(tenantId.toLowerCase(), origin).href;
  const partition = createHash(files.partition_digest).update(JSON.stringify([authority, clientId.toLowerCase(), ...(input.mode === azure_cli ? [input.mode] : [])])).digest(files.partition_encoding as BinaryToTextEncoding);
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
  if (!identity) throw new GatewayError(errors.configuration_required.code, input.settings.configuration_required_message ?? errors.configuration_required.message);
  return identity;
}

export function scopesFor(input: AuthenticationInput, resource: string): string[] {
  if (!Object.hasOwn(input.settings.resources, resource)) {
    throw refusal(errors.resource_unknown);
  }
  const scopes = input.settings.resources[resource]?.scopes;
  if (!scopes?.length || scopes.some((scope) => typeof scope !== "string" || !scope)) {
    throw refusal(errors.scopes_unconfigured);
  }
  return [...scopes];
}

export function cacheProtection(): string | null {
  if (process.platform === platforms.names.macos) return platforms.protections.keychain;
  if (process.platform === platforms.names.windows) return platforms.protections.dpapi;
  return null;
}
