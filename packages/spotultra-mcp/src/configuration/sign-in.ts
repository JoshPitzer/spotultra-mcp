import type { AuthenticationSettings } from "@spotultra/authentication";
import { GatewayError } from "@spotultra/gateway-core";
import type { PermissionApi } from "./permissions.js";
import { configurationConfig } from "./config.js";
import { fill } from "./text.js";
import type { RuntimeSettings, SignInSettings } from "./types.js";

const scopesMissing = configurationConfig.errors.scopes_missing;

export function signInSettings(settings: RuntimeSettings, mode: keyof RuntimeSettings["sign_in_scopes"]["modes"], apis: readonly PermissionApi[], lookup: readonly string[]): SignInSettings {
  const named = settings.sign_in_scopes.modes[mode];
  const configured = settings.authentication.resources;
  if (named === undefined) {
    const chosen = lookup.length > 0 && settings.directory_lookup.modes.includes(mode);
    const resources = Object.fromEntries(Object.entries(configured).filter(([name, resource]) => resource.optional !== true || (chosen && name === settings.directory_lookup.resource)));
    return { settings: { ...settings.authentication, resources }, consent_scopes: [] };
  }
  const resources: Record<string, { readonly scopes: readonly string[]; readonly optional?: boolean }> = {};
  const consent = new Map<string, readonly string[]>();
  for (const resource of Object.keys(configured)) {
    const entry = named[resource];
    const api = entry === undefined ? undefined : apis.find((candidate) => candidate.key === entry.permissions);
    if (configured[resource]!.optional === true) {
      const chosen = lookup.flatMap((kind) => api?.optional?.[kind] ?? []);
      if (entry === undefined || api === undefined || chosen.length === 0) continue;
      const byName = chosen.filter((scope) => api.scopes[settings.sign_in_scopes.consent].includes(scope));
      resources[resource] = { scopes: byName.length ? byName.map((scope) => `${entry.audience}${settings.sign_in_scopes.separator}${scope}`) : configured[resource]!.scopes, optional: true };
      continue;
    }
    const scopes = api?.scopes[settings.sign_in_scopes.consent];
    if (entry === undefined || scopes === undefined || scopes.length === 0) {
      throw new GatewayError(scopesMissing.code, fill(scopesMissing.message, { resource }));
    }
    resources[resource] = { scopes: configured[resource]!.scopes };
    if (!consent.has(entry.permissions)) consent.set(entry.permissions, scopes.map((scope) => `${entry.audience}${settings.sign_in_scopes.separator}${scope}`));
  }
  const authentication: AuthenticationSettings = { ...settings.authentication, resources };
  return { settings: authentication, consent_scopes: [...consent.values()].flat() };
}
