import { contractsConfig } from "../contracts/config.js";
import type { ReconciliationCompletion, ReconciliationRead, ReconciliationReadCandidate } from "../contracts/index.js";
import { lifecycleConfig } from "./config.js";
import type { LifecycleRequest, LifecycleResult, LinkedOperation, NextRead, ReconciliationInput, ReconciliationTracking } from "./types.js";
import { active, delay, pause } from "./timing.js";
import { failureCode, LifecycleError } from "./errors.js";
import { header } from "./headers.js";
import { sameJson } from "../shared/json.js";
import { lifecycleKinds, outcomes } from "./support.js";
import { composeBound, composeLocation, followsItself, linkedValues, requireLinkedRead, returned } from "./bindings.js";
import { RESPONSE_HEADER_PREFIX } from "../shared/addresses.js";

const { errors, stopReasons, timing } = lifecycleConfig;
const contracted = contractsConfig.grammar.location_target_origins.contracted;

type ReadDefinition = ReconciliationRead | ReconciliationReadCandidate;

interface SelectedRead {
  readonly definition: ReadDefinition;
  readonly operation: LinkedOperation;
  readonly request: LifecycleRequest;
  readonly values?: Readonly<Record<string, unknown>>;
  readonly located?: Readonly<Record<string, unknown>>;
}

function completion(definition: ReadDefinition): ReconciliationCompletion | undefined {
  return "disposition" in definition && definition.disposition === contractsConfig.grammar.dispositions.accepted_untrackable ? undefined : definition.completion;
}

async function selectRead(input: ReconciliationInput): Promise<SelectedRead | null> {
  const lifecycle = input.variant.lifecycle;
  if (lifecycle.kind !== lifecycleKinds.accepted_with_reconciliation_read) throw new LifecycleError(errors.reconciliation_not_declared);
  const definitions: readonly ReadDefinition[] = lifecycle.reads ?? [lifecycle.read];
  const selected: SelectedRead[] = [];
  for (const definition of definitions) {
    const operation = await input.resolve(definition.plane, definition.spotultraId);
    requireLinkedRead(operation.contract);
    if (input.resume !== undefined) {
      const resume = input.resume;
      if (resume.plane !== definition.plane || resume.id !== definition.spotultraId) continue;
      if (resume.contract_digest !== undefined && resume.contract_digest !== operation.digest || !sameJson(resume.completion, completion(definition))) throw new LifecycleError(errors.resume_binding_changed);
      selected.push({ definition, operation, request: resume.request, ...(resume.values === undefined ? {} : { values: resume.values }), ...(resume.located === undefined ? {} : { located: resume.located }) });
      continue;
    }
    if (definition.target !== undefined) {
      const location = header(input.response, definition.target.header);
      const scoped = definition.target.origin === contracted;
      const found = location === undefined ? scoped ? await composeBound(operation, input.values, definition.bindings, input.compose, input.response) : null : await composeLocation(operation, location, input.values, definition.bindings, input.limits, input.compose, { response: input.response, contracted: scoped });
      if (found === null && scoped) throw new LifecycleError(errors.accepted_handle_missing);
      if (found !== null) selected.push({ definition, operation, ...found, ...(scoped ? { values: found.located } : {}) });
      continue;
    }
    const values = linkedValues(input.values, definition.bindings, input.response);
    const request = await input.compose(operation, values);
    selected.push({ definition, operation, request, values });
  }
  if (selected.length > 1) throw new LifecycleError(errors.ambiguous_reconciliation_target);
  return selected[0] ?? null;
}

async function nextRead(input: ReconciliationInput, selected: SelectedRead): Promise<NextRead | null | undefined> {
  const result = "result" in selected.definition ? selected.definition.result : undefined;
  if (result === undefined) return undefined;
  try {
    const values = linkedValues(selected.values ?? {}, result.bindings);
    const operation = await input.resolve(result.plane, result.spotultraId);
    requireLinkedRead(operation.contract);
    await input.compose(operation, values);
    return { reference: operation.reference, values };
  } catch { return null; }
}

export async function reconcileAccepted(input: ReconciliationInput): Promise<LifecycleResult> {
  const response = input.response;
  let selected: SelectedRead | null;
  try { selected = await selectRead(input); }
  catch (error) {
    if (error instanceof LifecycleError && error.code === errors.accepted_handle_missing) return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.accepted_untrackable, stop_reason: stopReasons.accepted_handle_missing, follow_up_requests: 0, retry_safe: false, response_contract_status: input.variant.status };
    return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.in_progress, stop_reason: stopReasons.reconciliation_contract_unavailable, follow_up_requests: 0, retry_safe: false };
  }
  if (selected === null) return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.in_progress, stop_reason: stopReasons.location_invalid, follow_up_requests: 0, retry_safe: false };
  const result = await followSelected(input, selected);
  return selected.located === undefined ? result : { ...result, located: selected.located };
}

async function followSelected(input: ReconciliationInput, selected: SelectedRead): Promise<LifecycleResult> {
  let response = input.response;
  let requests = 0;
  let polls = 0;
  const definition = selected.definition;
  const expected = completion(definition);
  if (expected === undefined) return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.accepted_untrackable, stop_reason: stopReasons.location_untrackable, follow_up_requests: requests, retry_safe: false, response_contract_status: input.variant.status };
  if (!expected.path.startsWith(RESPONSE_HEADER_PREFIX) && !selected.operation.contract.selectablePaths.includes(expected.path)) return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.in_progress, stop_reason: stopReasons.reconciliation_contract_unavailable, follow_up_requests: requests, retry_safe: false };
  const match = "match" in definition ? definition.match : undefined;
  const untrackable = (reason: string): LifecycleResult => ({ response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.accepted_untrackable, stop_reason: reason, follow_up_requests: requests, retry_safe: false, polls_fetched: polls, response_contract_status: input.variant.status });
  let identity: unknown;
  if (match !== undefined) {
    const given = input.resume === undefined ? returned(input.response, match.from) : { present: input.resume.identity !== undefined, value: input.resume.identity };
    if (!given.present || given.value === "" || given.value === null) return untrackable(stopReasons.accepted_handle_missing);
    identity = given.value;
  }
  const settle = async (succeeded: boolean | null): Promise<LifecycleResult> => {
    const next = succeeded ? await nextRead(input, selected) : undefined;
    const settled = { response, contract: selected.operation.contract, operation_complete: true, follow_up_requests: requests, retry_safe: false as const, polls_fetched: polls, retry_after_ms: 0 };
    if (succeeded === null) return { ...settled, complete: false, result_complete: false, outcome: outcomes.accepted_untrackable, stop_reason: stopReasons.ended_undecided };
    if (next !== undefined) return { ...settled, complete: false, result_complete: false, outcome: next === null ? outcomes.succeeded_result_unavailable : outcomes.succeeded_result_pending, stop_reason: next === null ? stopReasons.result_contract_unavailable : stopReasons.succeeded, ...(next === null ? {} : { next_read: next }) };
    return { ...settled, complete: true, result_complete: true, outcome: succeeded ? outcomes.completed : outcomes.failed, stop_reason: succeeded ? stopReasons.succeeded : stopReasons.operation_failed };
  };
  const decided = (value: unknown): boolean | null | undefined => expected.succeededValues.some((entry) => entry === value) ? true : expected.failedValues.some((entry) => entry === value) ? false : expected.endedValues.some((entry) => entry === value) ? null : undefined;
  const initial = "initial" in definition && input.resume === undefined && definition.initial !== undefined ? returned(input.response, definition.initial) : { present: false };
  const already = initial.present ? decided(initial.value) : undefined;
  if (already !== undefined) {
    const { contract: _contract, ...settled } = await settle(already);
    return { ...settled, response_contract_status: input.variant.status };
  }
  const retryHeader = definition.target?.retryAfterHeader ?? input.retry_after_header;
  const stated = "pollDelaySeconds" in definition ? definition.pollDelaySeconds : undefined;
  const limits = stated === undefined ? input.limits : { ...input.limits, default_delay_ms: stated * timing.milliseconds_per_second };
  let delayMs = input.resume?.retry_after_ms ?? (definition.target?.retryAfterHeader === undefined ? limits.default_delay_ms : delay(input.response, limits, retryHeader));
  const tracking = (): ReconciliationTracking => ({
    plane: definition.plane,
    id: definition.spotultraId,
    contract_digest: selected.operation.digest,
    request: selected.request,
    completion: expected,
    retry_after_ms: delayMs,
    ...(selected.values === undefined ? {} : { values: selected.values }),
    ...(selected.located === undefined ? {} : { located: selected.located }),
    ...(identity === undefined || match === undefined ? {} : { identity, identity_at: match.to }),
    reference: selected.operation.reference,
  });
  const pending = (reason: string, extra: Partial<LifecycleResult> = {}): LifecycleResult => ({
    response,
    complete: false,
    operation_complete: false,
    result_complete: false,
    outcome: outcomes.in_progress,
    stop_reason: reason,
    follow_up_requests: requests,
    retry_safe: false,
    polls_fetched: polls,
    retry_after_ms: delayMs,
    tracking: tracking(),
    ...extra,
  });
  if (input.defer_polling === true) return pending(stopReasons.accepted_deferred);
  const itself = selected.operation.contract.plane === input.contract.plane && selected.operation.contract.spotultraId === input.contract.spotultraId;
  const once = input.single_poll === true || (itself && input.follow_itself !== true);
  if (itself && once && input.resume === undefined) return pending(stopReasons.checked_once);
  let wait = !once && (input.resume !== undefined || definition.target !== undefined || itself);
  for (;;) {
    try {
      if (wait) await pause(delayMs, input);
      active(input.signal);
      requests += 1;
    } catch { return pending(stopReasons.poll_unavailable); }
    try {
      response = await input.dispatch(selected.request, input.signal);
      polls += 1;
    } catch (error) { return pending(stopReasons.poll_unavailable, { failed_poll: failureCode(error) }); }
    const variant = selected.operation.contract.responseVariants.find((candidate) => candidate.status === response.status);
    if (variant === undefined) return pending(stopReasons.poll_refused, { failed_poll: { response } });
    if (followsItself(selected.operation.contract, variant.lifecycle)) {
      delayMs = delay(response, limits, retryHeader);
      if (once) return pending(stopReasons.checked_once);
      wait = true;
      continue;
    }
    if (variant.lifecycle.kind !== lifecycleKinds.terminal) return pending(stopReasons.poll_response_invalid);
    if (match !== undefined) {
      const seen = returned(response, match.to);
      if (!seen.present || !sameJson(seen.value, identity)) return { ...untrackable(stopReasons.tracked_identity_changed), lost_tracking: tracking() };
    }
    const state = returned(response, expected.path);
    if (!state.present) return pending(stopReasons.poll_response_invalid);
    if (expected.pendingValues.some((value) => value === state.value)) {
      delayMs = definition.target === undefined || definition.target.retryAfterHeader !== undefined ? delay(response, limits, retryHeader) : limits.default_delay_ms;
      if (once) return pending(stopReasons.checked_once);
      wait = true;
      continue;
    }
    const outcome = decided(state.value);
    if (outcome === undefined) return pending(stopReasons.poll_response_invalid);
    return settle(outcome);
  }
}
