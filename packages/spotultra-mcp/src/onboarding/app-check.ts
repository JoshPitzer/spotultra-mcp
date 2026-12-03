import { createReadStream } from "node:fs";
import { GatewayError, isObject, type JsonObject } from "@spotultra/gateway-core";
import { configurationConfig } from "../configuration/config.js";
import { appSettings, lookupKinds, optionalScopes, permissionApis, permissionIds, requiredScopes, type PermissionApi, type PermissionIds } from "../configuration/permissions.js";
import { fill } from "../configuration/text.js";
import { appCheckConfig } from "./config.js";

export type AppCheckState = "compatible" | "incompatible" | "run_command";
type Comparison = "value" | "set" | "count";

interface SettingRule {
  readonly path: readonly string[];
  readonly compare: Comparison;
  readonly absent?: unknown;
}

interface Configured {
  readonly resource: unknown;
  readonly id: unknown;
  readonly type: unknown;
}

export interface AppCheckReport extends JsonObject {
  readonly state: AppCheckState;
}

const { identity, permissions: access, errors } = appCheckConfig;
const rules = appCheckConfig.settings as Readonly<Record<string, SettingRule>>;

function refusal(error: { readonly code: string; readonly message: string }): GatewayError {
  return new GatewayError(error.code, error.message);
}

export async function readAppDefinition(file?: string): Promise<unknown> {
  if (file === undefined && process.stdin.isTTY) throw refusal(errors.no_input);
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of file === undefined ? process.stdin : createReadStream(file)) {
      const bytes = chunk as Buffer;
      size += bytes.byteLength;
      if (size > appCheckConfig.max_bytes) throw refusal(errors.too_large);
      chunks.push(bytes);
    }
    return JSON.parse(new TextDecoder(configurationConfig.files.decoder_label, { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw refusal(errors.unreadable);
  }
}

function at(value: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((node, key) => isObject(node) ? node[key] : undefined, value);
}

function found(app: unknown, rule: SettingRule): unknown {
  const value = at(app, rule.path) ?? rule.absent ?? null;
  return rule.compare === "count" && Array.isArray(value) ? value.length : value;
}

function matches(expected: unknown, actual: unknown, compare: Comparison): boolean {
  if (compare !== "set") return expected === actual;
  return Array.isArray(expected) && Array.isArray(actual) && new Set(expected).size === new Set(actual).size && expected.every((entry) => actual.includes(entry));
}

function configured(app: unknown): readonly Configured[] {
  const resources = at(app, access.path);
  return (Array.isArray(resources) ? resources : []).flatMap((resource: unknown) => {
    if (!isObject(resource)) return [];
    const entries = resource[access.access];
    return (Array.isArray(entries) ? entries : []).flatMap((entry: unknown) => isObject(entry) ? [{ resource: resource[access.resource], id: entry[access.id], type: entry[access.type] }] : []);
  });
}

function nameOf(ids: PermissionIds, api: PermissionApi | undefined, id: unknown): string | undefined {
  if (api === undefined) return undefined;
  return [...ids.get(api.key)!].find(([, candidate]) => candidate === id)?.[0];
}

export function appCheckCommand(clientId: string, program: string): AppCheckReport {
  const state: AppCheckState = "run_command";
  return { state, client_id: clientId, command: fill(appCheckConfig.command, { client_id: clientId, program }), next: fill(appCheckConfig.next[state], { program }) };
}

export function appCheck(document: unknown, published: unknown, definition: unknown, lookupApi: string, program: string): AppCheckReport {
  if (!isObject(definition) || typeof at(definition, identity.app_id) !== "string") throw refusal(errors.not_an_app);
  const apis = permissionApis(document);
  const ids = permissionIds(apis, published);
  const app = appSettings(document);
  const present = configured(definition);
  const idOf = (api: PermissionApi, scope: string): string => ids.get(api.key)!.get(scope)!;
  const has = (api: PermissionApi, scope: string): boolean => present.some((entry) => entry.resource === api.app_id && entry.type === access.delegated && entry.id === idOf(api, scope));
  const listed = (api: PermissionApi, scopes: readonly string[]): JsonObject[] => scopes.map((scope) => ({ api: api.key, permission: scope, id: idOf(api, scope) }));
  const settingsWrong = Object.entries(rules).flatMap(([setting, rule]) => {
    const actual = found(definition, rule);
    return matches(app[setting], actual, rule.compare) ? [] : [{ setting, expected: app[setting], found: actual } as JsonObject];
  });
  const requiredMissing = apis.flatMap((api) => listed(api, requiredScopes(api).filter((scope) => !has(api, scope))));
  const known = (entry: Configured): boolean => entry.type === access.delegated && apis.some((api) => entry.resource === api.app_id && [...requiredScopes(api), ...optionalScopes(api)].some((scope) => entry.id === idOf(api, scope)));
  const unexpected = present.filter((entry) => !known(entry)).map((entry) => {
    const api = apis.find((candidate) => candidate.app_id === entry.resource);
    const permission = entry.type === access.delegated ? nameOf(ids, api, entry.id) : undefined;
    return { resource_app_id: entry.resource, id: entry.id, type: entry.type, ...(api === undefined ? {} : { api: api.key }), ...(permission === undefined ? {} : { permission }) } as JsonObject;
  });
  const lookup = apis.find((api) => api.key === lookupApi);
  const state: Exclude<AppCheckState, "run_command"> = settingsWrong.length || requiredMissing.length ? "incompatible" : "compatible";
  return {
    state,
    ...Object.fromEntries(Object.entries(identity).map(([field, path]) => [field, at(definition, path) ?? null])),
    settings_wrong: settingsWrong,
    required_missing: requiredMissing,
    optional_present: apis.flatMap((api) => listed(api, optionalScopes(api).filter((scope) => has(api, scope)))),
    lookup_kinds: Object.fromEntries(Object.entries(lookupKinds(apis, lookupApi)).map(([kind, scopes]) => [kind, lookup !== undefined && scopes.every((scope) => has(lookup, scope))])),
    unexpected,
    next: fill(appCheckConfig.next[state], { program }),
    notes: appCheckConfig.notes,
  };
}
