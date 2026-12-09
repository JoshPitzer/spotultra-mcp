import type { Authentication, Inspection } from "@spotultra/authentication";
import type { JsonObject } from "@spotultra/gateway-core";
import { optionalScopes, requiredScopes, type PermissionApi } from "../configuration/permissions.js";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { programFor } from "../instructions/pages.js";
import { consentConfig } from "./config.js";
import { permissionName } from "../credentials/policy.js";

export type ConsentState = "consented" | "incomplete" | "unverified" | "not_applicable";
type ScopeState = "granted" | "not_granted" | "unverified";
type ApiState = "checked" | "unverified";

interface CheckedApi {
  readonly api: PermissionApi;
  readonly inspection: Inspection;
  readonly states: ReadonlyMap<string, ScopeState>;
}

export interface ConsentReport extends JsonObject {
  readonly state: ConsentState;
}

const scopeStates: readonly ScopeState[] = ["granted", "not_granted", "unverified"];

function inspectedScopes(configuration: ApplicationConfiguration, api: PermissionApi): readonly string[] | undefined {
  const named = configuration.settings.sign_in_scopes.modes[configuration.authentication.mode] ?? {};
  const resource = Object.keys(named).find((name) => named[name]!.permissions === api.key);
  return resource === undefined ? undefined : configuration.settings.authentication.resources[resource]?.scopes;
}

function scopeState(configuration: ApplicationConfiguration, inspection: Inspection, scope: string): ScopeState {
  if ("granted" in inspection) return inspection.granted.some((held) => permissionName(configuration, held) === scope.toLowerCase()) ? "granted" : "not_granted";
  return inspection.refused === "not_granted" ? "not_granted" : "unverified";
}

async function checkApi(configuration: ApplicationConfiguration, authentication: Authentication, api: PermissionApi, scopes: readonly string[]): Promise<CheckedApi> {
  const inspection = await authentication.inspect(scopes);
  const names = [...requiredScopes(api), ...optionalScopes(api)];
  return { api, inspection, states: new Map(names.map((scope) => [scope, scopeState(configuration, inspection, scope)])) };
}

function grouped(checked: CheckedApi, scopes: readonly string[]): JsonObject {
  return Object.fromEntries(scopeStates.map((state) => [state, scopes.filter((scope) => checked.states.get(scope) === state)]));
}

function apiReport(configuration: ApplicationConfiguration, checked: CheckedApi): JsonObject {
  const { api, inspection } = checked;
  const report = { api: api.key, name: api.name, required: grouped(checked, requiredScopes(api)), optional: grouped(checked, optionalScopes(api)) };
  if (!("refused" in inspection)) return { ...report, state: "checked" satisfies ApiState };
  const { refused, ...codes } = inspection;
  const state: ApiState = refused === "not_granted" ? "checked" : "unverified";
  return { ...report, state, reason: refused, message: fill(consentConfig.reasons[refused], { program: programFor(configuration) }), ...codes };
}

function kindState(states: readonly ScopeState[]): ScopeState {
  if (states.every((state) => state === "granted")) return "granted";
  return states.includes("not_granted") ? "not_granted" : "unverified";
}

function lookupKinds(configuration: ApplicationConfiguration, checked: readonly CheckedApi[]): JsonObject {
  const lookup = checked.find((entry) => entry.api.key === configuration.settings.directory_lookup.permissions);
  return Object.fromEntries(Object.entries(configuration.lookup_kinds).map(([kind, scopes]) => [kind, kindState(scopes.map((scope) => lookup?.states.get(scope) ?? "unverified"))]));
}

function overall(checked: readonly CheckedApi[]): ConsentState {
  const required = checked.flatMap((entry) => requiredScopes(entry.api).map((scope) => entry.states.get(scope)));
  if (required.includes("not_granted")) return "incomplete";
  return required.every((state) => state === "granted") ? "consented" : "unverified";
}

export async function appConsent(configuration: ApplicationConfiguration, authentication: Authentication): Promise<ConsentReport> {
  const { mode, tenant_id, client_id } = configuration.authentication;
  const program = programFor(configuration);
  const identity = { mode, ...(tenant_id === undefined ? {} : { tenant_id }), ...(client_id === undefined ? {} : { client_id }) };
  const notes = [...consentConfig.notes];
  if (configuration.settings.sign_in_scopes.modes[mode] === undefined) {
    return { state: "not_applicable", ...identity, next: fill(consentConfig.next.not_applicable, { program }), notes };
  }
  const checked: CheckedApi[] = [];
  for (const api of configuration.permission_apis) {
    const scopes = inspectedScopes(configuration, api);
    if (scopes !== undefined) checked.push(await checkApi(configuration, authentication, api, scopes));
  }
  const signIn = await authentication.status();
  const state = overall(checked);
  return {
    state,
    ...identity,
    ...(signIn.account === undefined ? {} : { account: signIn.account }),
    apis: checked.map((entry) => apiReport(configuration, entry)),
    lookup_kinds: lookupKinds(configuration, checked),
    next: fill(consentConfig.next[state], { program }),
    notes,
  };
}
