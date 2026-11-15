import type { AuthenticationSettings } from "@spotultra/authentication";
import { GatewayError } from "@spotultra/gateway-core";
import type { PermissionApi } from "../instructions/permissions.js";
import type { RuntimeSettings, SignInSettings } from "./types.js";

export function signInSettings(settings: RuntimeSettings, mode: keyof RuntimeSettings["sign_in_scopes"]["modes"], apis: readonly PermissionApi[]): SignInSettings {
  const named = settings.sign_in_scopes.modes[mode];
  if (named === undefined) return { settings: settings.authentication, consent_scopes: [] };
  const resources: Record<string, { readonly scopes: readonly string[] }> = {};
  const consent = new Map<string, readonly string[]>();
  for (const resource of Object.keys(settings.authentication.resources)) {
    const entry = named[resource];
    const scopes = entry === undefined ? undefined : apis.find((api) => api.key === entry.permissions)?.scopes[settings.sign_in_scopes.consent];
    if (entry === undefined || scopes === undefined || scopes.length === 0) {
      throw new GatewayError("package_invalid", `Sign-in scopes are not configured for the authentication resource ${resource}.`);
    }
    resources[resource] = { scopes: scopes.map((scope) => `${entry.audience}${settings.sign_in_scopes.separator}${scope}`) };
    if (!consent.has(entry.permissions)) consent.set(entry.permissions, resources[resource].scopes);
  }
  const authentication: AuthenticationSettings = { ...settings.authentication, resources };
  return { settings: authentication, consent_scopes: [...consent.values()].flat() };
}
