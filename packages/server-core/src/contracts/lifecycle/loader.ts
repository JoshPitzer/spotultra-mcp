import type { ContractValidationContext } from "../validation/options.js";
import { canonicalControlJson, loadReconciliationCandidate, loadReconciliationCompletion, loadReconciliationMatch, loadReconciliationResult, loadResponseLocationTarget, loadStateAddress, loadTerminalContinuation } from "./reconciliation.js";
import { loadBindings, readIdentityReference } from "../controls/bindings.js";
import { lifecycleConfig } from "./config.js";
import type { Plane, ReconciliationReadCandidate, ResponseLifecycle } from "../model/types.js";
import { CLOSED_KEYS, KEYS } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { compareUtf8, isPlainJsonArray, isPlainJsonObject, isSuccessStatus, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";
import { lifecyclePlanePermitted } from "../validation/options.js";

const ACCEPTED_STATUS = lifecycleConfig.bounds.accepted_status;

const LIFECYCLE = lifecycleConfig.grammar.lifecycle_kinds;

export function loadLifecycle(context: ContractValidationContext, obj: object, status: number, plane: Plane): ResponseLifecycle {
  const kind = requireString(obj, KEYS.kind);
  if (kind === LIFECYCLE.terminal) {
    requireClosedKeys(obj, CLOSED_KEYS.lifecycle_terminal);
    const continuationRaw = readOwnDataValue(obj, KEYS.continuation);
    return Object.freeze({ kind, ...(continuationRaw.present ? { continuation: loadTerminalContinuation(context, continuationRaw.value) } : {}) }) as ResponseLifecycle;
  }
  if (kind === LIFECYCLE.fabric_core_lro) {
    requireClosedKeys(obj, CLOSED_KEYS.lifecycle_fabric_core_lro);
    if (status !== ACCEPTED_STATUS || !lifecyclePlanePermitted(context, kind, plane)) {
      fail();
    }
    const resultStatusRaw = readOwnDataValue(obj, KEYS.result_status);
    if (!resultStatusRaw.present) {
      return Object.freeze({ kind }) as ResponseLifecycle;
    }
    if (!isSuccessStatus(resultStatusRaw.value)) {
      fail();
    }
    return Object.freeze({ kind, resultStatus: resultStatusRaw.value }) as ResponseLifecycle;
  }
  if (kind === LIFECYCLE.accepted_untrackable) {
    requireClosedKeys(obj, CLOSED_KEYS.lifecycle_accepted_untrackable);
    if (status !== ACCEPTED_STATUS) {
      fail();
    }
    return Object.freeze({ kind }) as ResponseLifecycle;
  }
  if (kind !== LIFECYCLE.accepted_with_reconciliation_read) {
    fail();
  }
  requireClosedKeys(obj, CLOSED_KEYS.lifecycle_reconciliation);
  const readRaw = readOwnDataValue(obj, KEYS.read);
  const readsRaw = readOwnDataValue(obj, KEYS.reads);
  if (readRaw.present === readsRaw.present) {
    fail();
  }
  if (readsRaw.present) {
    if (status !== ACCEPTED_STATUS) {fail();}
    if (!isPlainJsonArray(readsRaw.value, context.limits.maxReconciliationReads) || readsRaw.value.length < lifecycleConfig.bounds.minimum_reconciliation_reads) {fail();}
    const reads: ReconciliationReadCandidate[] = [];
    let previous: string | undefined;
    for (const raw of readsRaw.value) {
      const canonicalCandidate = canonicalControlJson(raw);
      if (previous !== undefined && compareUtf8(previous, canonicalCandidate) >= 0) {fail();}
      previous = canonicalCandidate;
      reads.push(loadReconciliationCandidate(context, raw));
    }
    return Object.freeze({ kind, reads: Object.freeze(reads) }) as unknown as ResponseLifecycle;
  }
  if (!isPlainJsonObject(readRaw.value)) {fail();}
  const read = readRaw.value;
  requireClosedKeys(read, CLOSED_KEYS.reconciliation_read);
  const identity = readIdentityReference(read);
  const targetRaw = readOwnDataValue(read, KEYS.target);
  const target = targetRaw.present ? loadResponseLocationTarget(targetRaw.value) : undefined;
  const bindingsRaw = readOwnDataValue(read, KEYS.bindings);
  if (!targetRaw.present && !bindingsRaw.present) {
    fail();
  }
  const bindings = bindingsRaw.present ? loadBindings(context, bindingsRaw.value, target !== undefined, true) : Object.freeze([]);
  const completionRaw = readOwnDataValue(read, KEYS.completion);
  if (!completionRaw.present) {fail();}
  const completion = loadReconciliationCompletion(context, completionRaw.value);
  const resultRaw = readOwnDataValue(read, KEYS.result);
  if (resultRaw.present && target !== undefined) {fail();}
  const recovery = readOwnDataValue(read, KEYS.recover_uncertain_write);
  if (recovery.present && (recovery.value !== true || status !== ACCEPTED_STATUS || identity.plane !== plane ||
      target?.origin !== lifecycleConfig.grammar.location_target_origins.contracted)) fail();
  const delayRaw = readOwnDataValue(read, KEYS.poll_delay_seconds);
  if (delayRaw.present && (!Number.isSafeInteger(delayRaw.value) || (delayRaw.value as number) < 1)) {fail();}
  const initialRaw = readOwnDataValue(read, KEYS.initial);
  const matchRaw = readOwnDataValue(read, KEYS.match);
  return Object.freeze({
    kind,
    read: Object.freeze({
      ...identity,
      bindings,
      ...(recovery.present ? { recoverUncertainWrite: true } : {}),
      ...(target === undefined ? {} : { target }),
      completion,
      ...(delayRaw.present ? { pollDelaySeconds: delayRaw.value as number } : {}),
      ...(resultRaw.present ? { result: loadReconciliationResult(context, resultRaw.value) } : {}),
      ...(initialRaw.present ? { initial: loadStateAddress(context, initialRaw.value) } : {}),
      ...(matchRaw.present ? { match: loadReconciliationMatch(context, matchRaw.value) } : {}),
    }),
  }) as ResponseLifecycle;
}
