import type { ReconciliationCompletion, ReconciliationRead, ReconciliationReadCandidate } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import type { LifecycleRequest, LifecycleResult, LinkedOperation, ReconciliationInput, ReconciliationTracking } from "./types.js";
import { active, clock, deadlineSignal, delay, failureCode, header, LifecycleError, pause, readPath, sameJson } from "./support.js";
import { composeLocation, linkedValues, requireLinkedRead } from "./bindings.js";

const { errors, stopReasons } = lifecycleConfig;

type ReadDefinition = ReconciliationRead | ReconciliationReadCandidate;

interface SelectedRead {
  readonly definition: ReadDefinition;
  readonly operation: LinkedOperation;
  readonly request: LifecycleRequest;
}

function completion(definition: ReadDefinition): ReconciliationCompletion | undefined {
  return "disposition" in definition && definition.disposition === "accepted_untrackable" ? undefined : definition.completion;
}

async function selectRead(input: ReconciliationInput): Promise<SelectedRead | null> {
  const lifecycle = input.variant.lifecycle;
  if (lifecycle.kind !== "accepted_with_reconciliation_read") throw new LifecycleError(errors.reconciliation_not_declared);
  const definitions: readonly ReadDefinition[] = lifecycle.reads ?? [lifecycle.read];
  const selected: SelectedRead[] = [];
  for (const definition of definitions) {
    const operation = await input.resolve(definition.plane, definition.spotultraId);
    requireLinkedRead(operation.contract);
    if (input.resume !== undefined) {
      const resume = input.resume;
      if (resume.plane !== definition.plane || resume.id !== definition.spotultraId) continue;
      if (resume.contract_digest !== undefined && resume.contract_digest !== operation.digest || !sameJson(resume.completion, completion(definition)) || resume.request.method !== shared.http.methods.get) throw new LifecycleError(errors.resume_binding_changed);
      selected.push({ definition, operation, request: resume.request });
      continue;
    }
    let request: LifecycleRequest | null;
    if (definition.target !== undefined) {
      const location = header(input.response, definition.target.header);
      request = location === undefined ? null : await composeLocation(operation, location, input.values, definition.bindings, input.limits, input.compose);
    } else {
      request = await input.compose(operation, linkedValues(input.values, definition.bindings));
      if (request.method !== shared.http.methods.get) throw new LifecycleError(errors.invalid_linked_read_contract);
    }
    if (request !== null) selected.push({ definition, operation, request });
  }
  if (selected.length > 1) throw new LifecycleError(errors.ambiguous_reconciliation_target);
  return selected[0] ?? null;
}

export async function reconcileAccepted(input: ReconciliationInput): Promise<LifecycleResult> {
  const now = clock(input);
  let started: number;
  try { started = now(); }
  catch {
    return { response: input.response, complete: false, operation_complete: false, result_complete: false, outcome: "in_progress", stop_reason: stopReasons.time_limit, follow_up_requests: 0, retry_safe: false };
  }
  let response = input.response;
  let requests = 0;
  let polls = 0;
  let selected: SelectedRead | null;
  try { selected = await selectRead(input); }
  catch {
    return { response, complete: false, operation_complete: false, result_complete: false, outcome: "in_progress", stop_reason: stopReasons.reconciliation_contract_unavailable, follow_up_requests: requests, retry_safe: false };
  }
  if (selected === null) return { response, complete: false, operation_complete: false, result_complete: false, outcome: "in_progress", stop_reason: stopReasons.location_invalid, follow_up_requests: requests, retry_safe: false };
  const definition = selected.definition;
  const expected = completion(definition);
  if (expected === undefined) return { response, complete: false, operation_complete: false, result_complete: false, outcome: "accepted_untrackable", stop_reason: stopReasons.location_untrackable, follow_up_requests: requests, retry_safe: false, response_contract_status: input.variant.status };
  if (!selected.operation.contract.selectablePaths.includes(expected.path)) return { response, complete: false, operation_complete: false, result_complete: false, outcome: "in_progress", stop_reason: stopReasons.reconciliation_contract_unavailable, follow_up_requests: requests, retry_safe: false };
  const retryHeader = definition.target?.retryAfterHeader ?? input.retry_after_header;
  let delayMs = input.resume?.retry_after_ms ?? (definition.target?.retryAfterHeader === undefined ? input.limits.default_delay_ms : delay(input.response, input.limits, retryHeader));
  const tracking = (): ReconciliationTracking => ({
    plane: definition.plane,
    id: definition.spotultraId,
    ...(selected.operation.digest === undefined ? {} : { contract_digest: selected.operation.digest }),
    request: selected.request,
    completion: expected,
    retry_after_ms: delayMs,
  });
  const pending = (reason: string, extra: Partial<LifecycleResult> = {}): LifecycleResult => ({
    response,
    complete: false,
    operation_complete: false,
    result_complete: false,
    outcome: "in_progress",
    stop_reason: reason,
    follow_up_requests: requests,
    retry_safe: false,
    polls_fetched: polls,
    retry_after_ms: delayMs,
    tracking: tracking(),
    ...extra,
  });
  if (input.defer_polling === true) return pending(stopReasons.accepted_deferred);
  const once = input.single_poll === true;
  let wait = !once && (input.resume !== undefined || definition.target !== undefined);
  for (;;) {
    if (polls >= input.limits.max_polls) return pending(stopReasons.max_polls);
    let time: number;
    try { time = now(); } catch { return pending(stopReasons.time_limit); }
    if (time < started || time - started + (wait ? delayMs : 0) >= input.limits.max_duration_ms) return pending(stopReasons.time_limit);
    let signal: AbortSignal;
    try {
      if (wait) await pause(delayMs, input);
      active(input.signal);
      if (now() - started >= input.limits.max_duration_ms) return pending(stopReasons.time_limit);
      requests += 1;
      signal = deadlineSignal(input.signal, input.limits.max_duration_ms - (now() - started));
    } catch { return pending(stopReasons.poll_unavailable); }
    try {
      response = await input.dispatch(selected.request, signal);
      polls += 1;
    } catch (error) { return pending(stopReasons.poll_unavailable, { failed_poll: failureCode(error) }); }
    const variant = selected.operation.contract.responseVariants.find((candidate) => candidate.status === response.status);
    if (variant === undefined) return pending(stopReasons.poll_refused, { failed_poll: { response } });
    if (variant.lifecycle.kind !== "terminal") return pending(stopReasons.poll_response_invalid);
    const state = readPath(response.body, expected.path);
    if (!state.present) return pending(stopReasons.poll_response_invalid);
    if (expected.pendingValues.some((value) => value === state.value)) {
      delayMs = definition.target === undefined || definition.target.retryAfterHeader !== undefined ? delay(response, input.limits, retryHeader) : input.limits.default_delay_ms;
      if (once) return pending(stopReasons.checked_once);
      wait = true;
      continue;
    }
    const succeeded = expected.succeededValues.some((value) => value === state.value);
    const failed = expected.failedValues.some((value) => value === state.value);
    if (!succeeded && !failed) return pending(stopReasons.poll_response_invalid);
    return {
      response,
      contract: selected.operation.contract,
      complete: true,
      operation_complete: true,
      result_complete: true,
      outcome: succeeded ? "completed" : "failed",
      stop_reason: succeeded ? stopReasons.succeeded : stopReasons.operation_failed,
      follow_up_requests: requests,
      retry_safe: false,
      polls_fetched: polls,
      retry_after_ms: 0,
    };
  }
}
