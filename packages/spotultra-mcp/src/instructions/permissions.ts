import { GatewayError, isObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import { instructionsConfig } from "./config.js";

export interface PermissionApi {
  readonly key: string;
  readonly name: string;
  readonly app_id: string;
  readonly scopes: { readonly user: readonly string[]; readonly admin: readonly string[] };
  readonly optional?: Readonly<Record<string, readonly string[]>>;
}

const invalid = instructionsConfig.errors.permissions_invalid;
const { consents: consentNames, names: valueNames, formats } = instructionsConfig.permissions;
const consents = consentNames as readonly (keyof PermissionApi["scopes"])[];

function names(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.length > 0) && new Set(value).size === value.length;
}

function quoted(scopes: readonly string[]): string {
  return scopes.map((scope) => fill(formats.query_item, { scope })).join(formats.query_separator);
}

function listed(scopes: readonly string[]): string {
  return scopes.map((scope) => fill(formats.name_item, { scope })).join(formats.name_separator);
}

export function permissionApis(document: unknown): readonly PermissionApi[] {
  const apis = isObject(document) ? document.apis : undefined;
  if (!Array.isArray(apis) || !apis.every((api) => isObject(api) && typeof api.key === "string" && typeof api.name === "string" && typeof api.app_id === "string" && isObject(api.scopes) && consents.every((consent) => names((api.scopes as Record<string, unknown>)[consent]))
    && (api.optional === undefined || isObject(api.optional) && Object.values(api.optional).every((kind) => names(kind) && kind.every((scope) => consents.some((consent) => ((api.scopes as Record<string, string[]>)[consent] ?? []).includes(scope))))))) {
    throw new GatewayError(invalid.code, invalid.message);
  }
  return apis as readonly PermissionApi[];
}

export function permissionValues(apis: readonly PermissionApi[]): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  const totals: Record<string, number> = {};
  for (const api of apis) {
    const key = api.key;
    values[fill(valueNames.api, { key })] = api.app_id;
    values[fill(valueNames.name, { key })] = api.name;
    for (const consent of consents) {
      const scopes = api.scopes[consent];
      values[fill(valueNames.consent_count, { key, consent })] = String(scopes.length);
      values[fill(valueNames.consent_query, { key, consent })] = quoted(scopes);
      values[fill(valueNames.consent_names, { key, consent })] = listed(scopes);
      if (api.optional === undefined) totals[consent] = (totals[consent] ?? 0) + scopes.length;
    }
    if (api.optional === undefined) continue;
    const every = consents.flatMap((consent) => api.scopes[consent]);
    values[fill(valueNames.count, { key })] = String(every.length);
    values[fill(valueNames.query, { key })] = quoted(every);
    values[fill(valueNames.kinds, { key })] = Object.keys(api.optional).join(formats.kind_separator);
    for (const [kind, scopes] of Object.entries(api.optional)) values[fill(valueNames.kind_names, { key, kind })] = listed(scopes);
  }
  for (const consent of consents) values[fill(valueNames.consent_total, { consent })] = String(totals[consent] ?? 0);
  values[valueNames.total] = String(Object.values(totals).reduce((sum, count) => sum + count, 0));
  return values;
}

export function lookupKinds(apis: readonly PermissionApi[], key: string): Readonly<Record<string, readonly string[]>> {
  return apis.find((api) => api.key === key)?.optional ?? {};
}
