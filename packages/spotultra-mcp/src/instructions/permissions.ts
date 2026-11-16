import { GatewayError, isObject } from "@spotultra/gateway-core";

export interface PermissionApi {
  readonly key: string;
  readonly name: string;
  readonly app_id: string;
  readonly scopes: { readonly user: readonly string[]; readonly admin: readonly string[] };
  readonly optional?: Readonly<Record<string, readonly string[]>>;
}

const consents = ["user", "admin"] as const;

function names(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.length > 0) && new Set(value).size === value.length;
}

export function permissionApis(document: unknown): readonly PermissionApi[] {
  const apis = isObject(document) ? document.apis : undefined;
  if (!Array.isArray(apis) || !apis.every((api) => isObject(api) && typeof api.key === "string" && typeof api.name === "string" && typeof api.app_id === "string" && isObject(api.scopes) && consents.every((consent) => names((api.scopes as Record<string, unknown>)[consent]))
    && (api.optional === undefined || isObject(api.optional) && Object.values(api.optional).every((kind) => names(kind) && kind.every((scope) => consents.some((consent) => ((api.scopes as Record<string, string[]>)[consent] ?? []).includes(scope))))))) {
    throw new GatewayError("package_invalid", "The setup permissions file is not valid.");
  }
  return apis as readonly PermissionApi[];
}

export function permissionValues(apis: readonly PermissionApi[]): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  const totals: Record<string, number> = {};
  for (const api of apis) {
    values[`${api.key}_api`] = api.app_id;
    values[`${api.key}_name`] = api.name;
    for (const consent of consents) {
      const scopes = api.scopes[consent];
      values[`${api.key}_${consent}_count`] = String(scopes.length);
      values[`${api.key}_${consent}_query`] = scopes.map((scope) => `'${scope}'`).join(",");
      values[`${api.key}_${consent}_names`] = scopes.map((scope) => `\`${scope}\``).join(", ");
      if (api.optional === undefined) totals[consent] = (totals[consent] ?? 0) + scopes.length;
    }
    if (api.optional === undefined) continue;
    const every = consents.flatMap((consent) => api.scopes[consent]);
    values[`${api.key}_count`] = String(every.length);
    values[`${api.key}_query`] = every.map((scope) => `'${scope}'`).join(",");
    values[`${api.key}_kinds`] = Object.keys(api.optional).join(",");
    for (const [kind, scopes] of Object.entries(api.optional)) values[`${api.key}_${kind}_names`] = scopes.map((scope) => `\`${scope}\``).join(", ");
  }
  for (const consent of consents) values[`${consent}_permission_count`] = String(totals[consent] ?? 0);
  values.permission_count = String(Object.values(totals).reduce((sum, count) => sum + count, 0));
  return values;
}

export function lookupKinds(apis: readonly PermissionApi[], key: string): Readonly<Record<string, readonly string[]>> {
  return apis.find((api) => api.key === key)?.optional ?? {};
}
