import { consents, type PermissionApi } from "../configuration/permissions.js";
import { fill } from "../configuration/text.js";
import { instructionsConfig } from "./config.js";

const { names: valueNames, formats } = instructionsConfig.permissions;
const { names: appNames, formats: appFormats } = instructionsConfig.app;

function quoted(scopes: readonly string[]): string {
  return scopes.map((scope) => fill(formats.query_item, { scope })).join(formats.query_separator);
}

function listed(scopes: readonly string[]): string {
  return scopes.map((scope) => fill(formats.name_item, { scope })).join(formats.name_separator);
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

export function appValues(app: Readonly<Record<string, unknown>>): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(app).flatMap(([field, value]) => [
    [fill(appNames.value, { field }), Array.isArray(value) ? value.join(appFormats.list_separator) : String(value)],
    [fill(appNames.json, { field }), JSON.stringify(value)],
  ]));
}
