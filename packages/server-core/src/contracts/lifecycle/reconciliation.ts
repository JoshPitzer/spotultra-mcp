import type { ContractValidationContext } from "../validation/options.js";
import { loadBindings, readIdentityReference, slotPath } from "../controls/bindings.js";
import { requireSafeControlPath } from "../controls/paths.js";
import type { JsonScalar, ReconciliationCompletion, ReconciliationMatch, ReconciliationReadCandidate, ReconciliationResult, ResponseLocationTarget, TerminalContinuation } from "../model/types.js";
import { LOCATIONS, RESPONSE_HEADER_PREFIX } from "../../shared/addresses.js";
import { CLOSED_KEYS, KEYS, PATTERNS } from "../schema/vocabulary.js";
import { shared } from "../../shared/config.js";
import { lifecycleConfig } from "./config.js";
import { fail } from "../validation/errors.js";
import { compareUtf8, isJsonScalar, isPlainJsonArray, isPlainJsonObject, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";

const { dispositions: DISPOSITIONS, location_target_kind: LOCATION_TARGET_KIND, location_target_origins: LOCATION_TARGET_ORIGINS } = lifecycleConfig.grammar;

export function loadReconciliationResult(context: ContractValidationContext, value: unknown): ReconciliationResult {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.reconciliation_result);
  const identity = readIdentityReference(value);
  return Object.freeze({ ...identity, bindings: loadBindings(context, readOwnDataValue(value, KEYS.bindings).value, false) });
}

function loadScalarSet(context: ContractValidationContext, value: unknown, emptyAllowed = false): readonly JsonScalar[] {
  if (!isPlainJsonArray(value, context.limits.maxScalarSetItems) || value.length === 0 && !emptyAllowed) {
    fail();
  }
  const result: JsonScalar[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isJsonScalar(entry)) {
      fail();
    }
    const key = JSON.stringify(entry);
    if (seen.has(key)) {
      fail();
    }
    seen.add(key);
    result.push(entry as JsonScalar);
  }
  return Object.freeze(result);
}

export function loadResponseLocationTarget(value: unknown): ResponseLocationTarget {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.location_target);
  const { headers } = shared.http;
  const header = requireString(value, KEYS.header);
  if (requireString(value, KEYS.kind) !== LOCATION_TARGET_KIND || header.toLowerCase() !== headers.location) {fail();}
  const retryAfterRaw = readOwnDataValue(value, KEYS.retry_after_header);
  if (retryAfterRaw.present && (typeof retryAfterRaw.value !== "string" || retryAfterRaw.value.toLowerCase() !== headers.retry_after)) {fail();}
  const originRaw = readOwnDataValue(value, KEYS.origin);
  if (originRaw.present && originRaw.value !== LOCATION_TARGET_ORIGINS.contracted) {fail();}
  return Object.freeze({
    kind: LOCATION_TARGET_KIND as ResponseLocationTarget["kind"],
    header,
    ...(retryAfterRaw.present ? { retryAfterHeader: retryAfterRaw.value as string } : {}),
    ...(originRaw.present ? { origin: originRaw.value as NonNullable<ResponseLocationTarget["origin"]> } : {}),
  });
}

export function loadStateAddress(context: ContractValidationContext, value: unknown): string {
  if (typeof value !== "string") {fail();}
  if (!value.startsWith(RESPONSE_HEADER_PREFIX)) {return requireSafeControlPath(context, value, LOCATIONS.response);}
  if (!PATTERNS.control_header_name.test(value.slice(RESPONSE_HEADER_PREFIX.length))) {fail();}
  return value;
}

export function loadReconciliationMatch(context: ContractValidationContext, value: unknown): ReconciliationMatch {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.reconciliation_match);
  return Object.freeze({ from: loadStateAddress(context, readOwnDataValue(value, KEYS.from).value), to: loadStateAddress(context, readOwnDataValue(value, KEYS.to).value) });
}

export function loadTerminalContinuation(context: ContractValidationContext, value: unknown): TerminalContinuation {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.lifecycle_continuation);
  const header = requireString(value, KEYS.header);
  const to = requireString(value, KEYS.to);
  if (!PATTERNS.control_header_name.test(header) || !PATTERNS.slot_address.test(to)) {fail();}
  requireSafeControlPath(context, slotPath(to));
  return Object.freeze({ header, to });
}

export function loadReconciliationCompletion(context: ContractValidationContext, value: unknown): ReconciliationCompletion {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.completion);
  const path = loadStateAddress(context, requireString(value, KEYS.path));
  const pendingValues = loadScalarSet(context, readOwnDataValue(value, KEYS.pending_values).value, true);
  const succeededValues = loadScalarSet(context, readOwnDataValue(value, KEYS.succeeded_values).value);
  const failedValues = loadScalarSet(context, readOwnDataValue(value, KEYS.failed_values).value, true);
  const ended = readOwnDataValue(value, KEYS.ended_values);
  const endedValues = ended.present ? loadScalarSet(context, ended.value) : [];
  const all = [...pendingValues, ...succeededValues, ...failedValues, ...endedValues].map((entry) => JSON.stringify(entry));
  if (new Set(all).size !== all.length) {fail();}
  return Object.freeze({ path, pendingValues, succeededValues, failedValues, endedValues });
}

export function canonicalControlJson(value: unknown): string {
  if (value === null || typeof value !== "object") {return JSON.stringify(value);}
  const syntax = lifecycleConfig.syntax.json;
  if (Array.isArray(value)) {return `${syntax.array_open}${value.map((entry) => canonicalControlJson(entry)).join(syntax.value_separator)}${syntax.array_close}`;}
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort(compareUtf8);
  return `${syntax.object_open}${keys.map((key) => `${JSON.stringify(key)}${syntax.name_separator}${canonicalControlJson(record[key])}`).join(syntax.value_separator)}${syntax.object_close}`;
}

export function loadReconciliationCandidate(context: ContractValidationContext, value: unknown): ReconciliationReadCandidate {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.reconciliation_candidate);
  const identity = readIdentityReference(value);
  const targetRaw = readOwnDataValue(value, KEYS.target);
  const bindingsRaw = readOwnDataValue(value, KEYS.bindings);
  if (!targetRaw.present || !bindingsRaw.present) {fail();}
  const target = loadResponseLocationTarget(targetRaw.value);
  const bindings = loadBindings(context, bindingsRaw.value, true);
  const disposition = requireString(value, KEYS.disposition);
  const completionRaw = readOwnDataValue(value, KEYS.completion);
  if (disposition === DISPOSITIONS.poll) {
    if (!completionRaw.present) {fail();}
    return Object.freeze({ ...identity, target, bindings, disposition, completion: loadReconciliationCompletion(context, completionRaw.value) }) as ReconciliationReadCandidate;
  }
  if (disposition !== DISPOSITIONS.accepted_untrackable || completionRaw.present) {fail();}
  return Object.freeze({ ...identity, target, bindings, disposition }) as ReconciliationReadCandidate;
}
