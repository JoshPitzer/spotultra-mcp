import { requireSafeControlPath } from "../controls/paths.js";
import type { JsonScalar, OperationIdentityReference, ReconciliationCompletion, ReconciliationMatch, ReconciliationReadCandidate, ReconciliationResult, ResponseLocationTarget, SlotBinding, TerminalContinuation } from "../model/types.js";
import { LOCATION_BINDING_PREFIX, LOCATION_SEPARATOR, LOCATIONS, RESPONSE_HEADER_PREFIX } from "../../shared/addresses.js";
import { CLOSED_KEYS, KEYS, PATTERNS } from "../schema/vocabulary.js";
import { shared } from "../../shared/config.js";
import { contractsConfig } from "../config.js";
import { fail } from "../validation/errors.js";
import { compareUtf8, isJsonScalar, isPlainJsonArray, isPlainJsonObject, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";
import { bounds } from "../validation/options.js";

const { dispositions: DISPOSITIONS, location_target_kind: LOCATION_TARGET_KIND, location_target_origins: LOCATION_TARGET_ORIGINS } = contractsConfig.grammar;

export function loadIdentityReference(obj: object): OperationIdentityReference {
  requireClosedKeys(obj, CLOSED_KEYS.identity_reference);
  const plane = requireString(obj, KEYS.plane);
  const spotultraId = requireString(obj, KEYS.spotultra_id);
  if (!PATTERNS.plane.test(plane) || !PATTERNS.spotultra_id.test(spotultraId)) {
    fail();
  }
  return Object.freeze({ plane, spotultraId });
}

export function readIdentityReference(obj: object): OperationIdentityReference {
  return loadIdentityReference(Object.assign(Object.create(null), {
    [KEYS.plane]: readOwnDataValue(obj, KEYS.plane).value,
    [KEYS.spotultra_id]: readOwnDataValue(obj, KEYS.spotultra_id).value,
  }) as object);
}

function slotPath(address: string): string {
  return address.slice(address.indexOf(LOCATION_SEPARATOR) + 1);
}

export function loadBindings(value: unknown, locationSource: boolean, responseSource = false): readonly SlotBinding[] {
  if (!isPlainJsonArray(value, bounds().maxBindings) || value.length === 0) {
    fail();
  }
  const result: SlotBinding[] = [];
  const seenFrom = new Set<string>();
  const seenTo = new Set<string>();
  for (const raw of value) {
    if (!isPlainJsonObject(raw)) {
      fail();
    }
    requireClosedKeys(raw, CLOSED_KEYS.binding);
    const from = requireString(raw, KEYS.from);
    const to = requireString(raw, KEYS.to);
    if (!PATTERNS.slot_address.test(to)) {
      fail();
    }
    requireSafeControlPath(slotPath(to));
    if (locationSource && PATTERNS.location_binding_source.test(from)) {
      const slot = from.slice(LOCATION_BINDING_PREFIX.length);
      if (slot !== to || !PATTERNS.safe_name_segment.test(slotPath(slot))) {
        fail();
      }
    } else {
      if (!PATTERNS.slot_address.test(from) && !(responseSource && PATTERNS.response_binding_source.test(from))) {
        fail();
      }
      requireSafeControlPath(slotPath(from));
    }
    if (seenFrom.has(from) || seenTo.has(to)) {
      fail();
    }
    seenFrom.add(from);
    seenTo.add(to);
    result.push(Object.freeze({ from, to }));
  }
  return Object.freeze(result);
}

export function loadReconciliationResult(value: unknown): ReconciliationResult {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.reconciliation_result);
  const identity = readIdentityReference(value);
  return Object.freeze({ ...identity, bindings: loadBindings(readOwnDataValue(value, KEYS.bindings).value, false) });
}

export function loadScalarSet(value: unknown, emptyAllowed = false): readonly JsonScalar[] {
  if (!isPlainJsonArray(value, bounds().maxScalarSetItems) || value.length === 0 && !emptyAllowed) {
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

export function loadStateAddress(value: unknown): string {
  if (typeof value !== "string") {fail();}
  if (!value.startsWith(RESPONSE_HEADER_PREFIX)) {return requireSafeControlPath(value, LOCATIONS.response);}
  if (!PATTERNS.control_header_name.test(value.slice(RESPONSE_HEADER_PREFIX.length))) {fail();}
  return value;
}

export function loadReconciliationMatch(value: unknown): ReconciliationMatch {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.reconciliation_match);
  return Object.freeze({ from: loadStateAddress(readOwnDataValue(value, KEYS.from).value), to: loadStateAddress(readOwnDataValue(value, KEYS.to).value) });
}

export function loadTerminalContinuation(value: unknown): TerminalContinuation {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.lifecycle_continuation);
  const header = requireString(value, KEYS.header);
  const to = requireString(value, KEYS.to);
  if (!PATTERNS.control_header_name.test(header) || !PATTERNS.slot_address.test(to)) {fail();}
  requireSafeControlPath(slotPath(to));
  return Object.freeze({ header, to });
}

export function loadReconciliationCompletion(value: unknown): ReconciliationCompletion {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.completion);
  const path = loadStateAddress(requireString(value, KEYS.path));
  const pendingValues = loadScalarSet(readOwnDataValue(value, KEYS.pending_values).value, true);
  const succeededValues = loadScalarSet(readOwnDataValue(value, KEYS.succeeded_values).value);
  const failedValues = loadScalarSet(readOwnDataValue(value, KEYS.failed_values).value, true);
  const all = [...pendingValues, ...succeededValues, ...failedValues].map((entry) => JSON.stringify(entry));
  if (new Set(all).size !== all.length) {fail();}
  return Object.freeze({ path, pendingValues, succeededValues, failedValues });
}

export function canonicalControlJson(value: unknown): string {
  if (value === null || typeof value !== "object") {return JSON.stringify(value);}
  const syntax = contractsConfig.syntax.json;
  if (Array.isArray(value)) {return `${syntax.array_open}${value.map((entry) => canonicalControlJson(entry)).join(syntax.value_separator)}${syntax.array_close}`;}
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort(compareUtf8);
  return `${syntax.object_open}${keys.map((key) => `${JSON.stringify(key)}${syntax.name_separator}${canonicalControlJson(record[key])}`).join(syntax.value_separator)}${syntax.object_close}`;
}

export function loadReconciliationCandidate(value: unknown): ReconciliationReadCandidate {
  if (!isPlainJsonObject(value)) {fail();}
  requireClosedKeys(value, CLOSED_KEYS.reconciliation_candidate);
  const identity = readIdentityReference(value);
  const targetRaw = readOwnDataValue(value, KEYS.target);
  const bindingsRaw = readOwnDataValue(value, KEYS.bindings);
  if (!targetRaw.present || !bindingsRaw.present) {fail();}
  const target = loadResponseLocationTarget(targetRaw.value);
  const bindings = loadBindings(bindingsRaw.value, true);
  const disposition = requireString(value, KEYS.disposition);
  const completionRaw = readOwnDataValue(value, KEYS.completion);
  if (disposition === DISPOSITIONS.poll) {
    if (!completionRaw.present) {fail();}
    return Object.freeze({ ...identity, target, bindings, disposition, completion: loadReconciliationCompletion(completionRaw.value) }) as ReconciliationReadCandidate;
  }
  if (disposition !== DISPOSITIONS.accepted_untrackable || completionRaw.present) {fail();}
  return Object.freeze({ ...identity, target, bindings, disposition }) as ReconciliationReadCandidate;
}
