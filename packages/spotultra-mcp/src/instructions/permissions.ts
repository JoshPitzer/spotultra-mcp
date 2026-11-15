import { GatewayError, isObject } from "@spotultra/gateway-core";

export interface PermissionApi {
  readonly key: string;
  readonly name: string;
  readonly app_id: string;
  readonly scopes: { readonly user: readonly string[]; readonly admin: readonly string[] };
}

const consents = ["user", "admin"] as const;

function names(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.length > 0) && new Set(value).size === value.length;
}

export function permissionApis(document: unknown): readonly PermissionApi[] {
  const apis = isObject(document) ? document.apis : undefined;
  if (!Array.isArray(apis) || !apis.every((api) => isObject(api) && typeof api.key === "string" && typeof api.name === "string" && typeof api.app_id === "string" && isObject(api.scopes) && consents.every((consent) => names((api.scopes as Record<string, unknown>)[consent])))) {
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
      totals[consent] = (totals[consent] ?? 0) + scopes.length;
    }
  }
  for (const consent of consents) values[`${consent}_permission_count`] = String(totals[consent] ?? 0);
  values.permission_count = String(Object.values(totals).reduce((sum, count) => sum + count, 0));
  return values;
}
