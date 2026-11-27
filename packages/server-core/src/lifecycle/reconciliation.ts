import { contractsConfig } from "../contracts/config.js";

const contracted = contractsConfig.grammar.location_target_origins.contracted;
import type { ReconciliationCompletion, ReconciliationRead, ReconciliationReadCandidate } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import type { LifecycleRequest, LifecycleResult, LinkedOperation, NextRead, ReconciliationInput, ReconciliationTracking } from "./types.js";
import { active, delay, failureCode, header, LifecycleError, lifecycleKinds, outcomes, pause, readPath, sameJson } from "./support.js";
import { composeLocation, followsItself, linkedValues, requireLinkedRead } from "./bindings.js";

const { errors, stopReasons } = lifecycleConfig;

type ReadDefinition = ReconciliationRead | ReconciliationReadCandidate;

interface SelectedRead {
  readonly definition: ReadDefinition;
  readonly operation: LinkedOperation;
  readonly request: LifecycleRequest;
  readonly values?: Readonly<Record<string, unknown>>;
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
      if (resume.contract_digest !== undefined && resume.contract_digest !== operation.digest || !sameJson(resume.completion, completion(definition)) || resume.request.method !== shared.http.methods.get) throw new LifecycleError(errors.resume_binding_changed);
      selected.push({ definition, operation, request: resume.request, ...(resume.values === undefined ? {} : { values: resume.values }) });
      continue;
    }
    if (definition.target !== undefined) {
      const location = header(input.response, definition.target.header);
      const scoped = definition.target.origin === contracted;
      const request = location === undefined ? null : await composeLocation(operation, location, input.values, definition.bindings, input.limits, input.compose, { response: input.response, contracted: scoped });
      if (request === null && scoped) throw new LifecycleError(errors.accepted_handle_missing);
      if (request !== null) selected.push({ definition, operation, request });
      continue;
    }
    const values = linkedValues(input.values, definition.bindings, input.response);
    const request = await input.compose(operation, values);
    if (request.method !== shared.http.methods.get) throw new LifecycleError(errors.invalid_linked_read_contract);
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
    const request = await input.compose(operation, values);
    if (request.method !== shared.http.methods.get || operation.reference === undefined) return null;
    return { reference: operation.reference, ...(operation.digest === undefined ? {} : { digest: operation.digest }), values };
  } catch { return null; }
}

export async function reconcileAccepted(input: ReconciliationInput): Promise<LifecycleResult> {
  let response = input.response;
  let requests = 0;
  let polls = 0;
  let selected: SelectedRead | null;
  try { selected = await selectRead(input); }
  catch (error) {
    if (error instanceof LifecycleError && error.code === errors.accepted_handle_missing) return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.accepted_untrackable, stop_reason: stopReasons.accepted_handle_missing, follow_up_requests: requests, retry_safe: false, response_contract_status: input.variant.status };
    return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.in_progress, stop_reason: stopReasons.reconciliation_contract_unavailable, follow_up_requests: requests, retry_safe: false };
  }
  if (selected === null) return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.in_progress, stop_reason: stopReasons.location_invalid, follow_up_requests: requests, retry_safe: false };
  const definition = selected.definition;
  const expected = completion(definition);
  if (expected === undefined) return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.accepted_untrackable, stop_reason: stopReasons.location_untrackable, follow_up_requests: requests, retry_safe: false, response_contract_status: input.variant.status };
  if (!selected.operation.contract.selectablePaths.includes(expected.path)) return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.in_progress, stop_reason: stopReasons.reconciliation_contract_unavailable, follow_up_requests: requests, retry_safe: false };
  const retryHeader = definition.target?.retryAfterHeader ?? input.retry_after_header;
  let delayMs = input.resume?.retry_after_ms ?? (definition.target?.retryAfterHeader === undefined ? input.limits.default_delay_ms : delay(input.response, input.limits, retryHeader));
  const tracking = (): ReconciliationTracking => ({
    plane: definition.plane,
    id: definition.spotultraId,
    ...(selected.operation.digest === undefined ? {} : { contract_digest: selected.operation.digest }),
    request: selected.request,
    completion: expected,
    retry_after_ms: delayMs,
    ...(selected.values === undefined ? {} : { values: selected.values }),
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
  const once = input.single_poll === true;
  const itself = selected.operation.contract.plane === input.contract.plane && selected.operation.contract.spotultraId === input.contract.spotultraId;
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
      delayMs = delay(response, input.limits, retryHeader);
      if (once) return pending(stopReasons.checked_once);
      wait = true;
      continue;
    }
    if (variant.lifecycle.kind !== lifecycleKinds.terminal) return pending(stopReasons.poll_response_invalid);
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
    const next = succeeded ? await nextRead(input, selected) : undefined;
    if (next !== undefined) {
      return {
        response,
        contract: selected.operation.contract,
        complete: false,
        operation_complete: true,
        result_complete: false,
        outcome: next === null ? outcomes.succeeded_result_unavailable : outcomes.succeeded_result_pending,
        stop_reason: next === null ? stopReasons.result_contract_unavailable : stopReasons.succeeded,
        follow_up_requests: requests,
        retry_safe: false,
        polls_fetched: polls,
        retry_after_ms: 0,
        ...(next === null ? {} : { next_read: next }),
      };
    }
    return {
      response,
      contract: selected.operation.contract,
      complete: true,
      operation_complete: true,
      result_complete: true,
      outcome: succeeded ? outcomes.completed : outcomes.failed,
      stop_reason: succeeded ? stopReasons.succeeded : stopReasons.operation_failed,
      follow_up_requests: requests,
      retry_safe: false,
      polls_fetched: polls,
      retry_after_ms: 0,
    };
  }
}
