import { GatewayError, isObject } from "@spotultra/gateway-core";
import { configurationConfig } from "./config.js";

export interface PermissionApi {
  readonly key: string;
  readonly name: string;
  readonly app_id: string;
  readonly scopes: { readonly user: readonly string[]; readonly admin: readonly string[] };
  readonly optional?: Readonly<Record<string, readonly string[]>>;
}

const invalid = configurationConfig.errors.permissions_invalid;
export const consents = configurationConfig.permissions.consents as readonly (keyof PermissionApi["scopes"])[];

function names(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.length > 0) && new Set(value).size === value.length;
}

export function permissionApis(document: unknown): readonly PermissionApi[] {
  const apis = isObject(document) ? document.apis : undefined;
  if (!Array.isArray(apis) || !apis.every((api) => isObject(api) && typeof api.key === "string" && typeof api.name === "string" && typeof api.app_id === "string" && isObject(api.scopes) && consents.every((consent) => names((api.scopes as Record<string, unknown>)[consent]))
    && (api.optional === undefined || isObject(api.optional) && Object.values(api.optional).every((kind) => names(kind) && kind.every((scope) => consents.some((consent) => ((api.scopes as Record<string, string[]>)[consent] ?? []).includes(scope))))))) {
    throw new GatewayError(invalid.code, invalid.message);
  }
  return apis as readonly PermissionApi[];
}

export type PermissionIds = ReadonlyMap<string, ReadonlyMap<string, string>>;

export function permissionIds(apis: readonly PermissionApi[], published: unknown): PermissionIds {
  const sources = isObject(published) && Array.isArray(published.apis) ? published.apis : [];
  return new Map(apis.map((api) => {
    const source: unknown = sources.find((entry) => isObject(entry) && entry.app_id === api.app_id);
    const scopes: readonly unknown[] = isObject(source) && Array.isArray(source.scopes) ? source.scopes : [];
    const ids = new Map(scopes.flatMap((scope) => isObject(scope) && typeof scope.value === "string" && typeof scope.id === "string" ? [[scope.value, scope.id] as const] : []));
    if (consents.some((consent) => api.scopes[consent].some((scope) => !ids.has(scope)))) throw new GatewayError(invalid.code, invalid.message);
    return [api.key, ids];
  }));
}

export function lookupKinds(apis: readonly PermissionApi[], key: string): Readonly<Record<string, readonly string[]>> {
  return apis.find((api) => api.key === key)?.optional ?? {};
}

export function appSettings(document: unknown): Readonly<Record<string, unknown>> {
  const app = isObject(document) ? document.app : undefined;
  if (!isObject(app)) throw new GatewayError(invalid.code, invalid.message);
  return app;
}

export function requiredScopes(api: PermissionApi): readonly string[] {
  return api.optional === undefined ? [...api.scopes.user] : [];
}

export function optionalScopes(api: PermissionApi): readonly string[] {
  return api.optional === undefined ? [...api.scopes.admin] : consents.flatMap((consent) => api.scopes[consent]);
}

export function appRequirements(document: unknown, published: unknown): Readonly<Record<string, unknown>> {
  const apis = permissionApis(document);
  const ids = permissionIds(apis, published);
  return {
    app: appSettings(document),
    permissions: apis.map((api) => ({
      api: api.key,
      name: api.name,
      resource_app_id: api.app_id,
      required: requiredScopes(api),
      optional: optionalScopes(api),
      consent: Object.fromEntries(consents.flatMap((consent) => api.scopes[consent].map((scope) => [scope, consent]))),
      ids: Object.fromEntries(consents.flatMap((consent) => api.scopes[consent].map((scope) => [scope, ids.get(api.key)!.get(scope)]))),
      ...(api.optional === undefined ? {} : { optional_kinds: api.optional }),
    })),
    notes: configurationConfig.requirements.notes,
  };
}

export class UnknownLookupKind extends Error {}
