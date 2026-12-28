import { isBinaryRoot } from "../contracts/index.js";
import { pattern } from "../shared/pattern.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import type { LongRunningPolicy, LifecycleInput, LifecycleResult, TrackingDispatch } from "./types.js";
import { active, delay, pause } from "./timing.js";
import { trackingUrl } from "./urls.js";
import { failureCode, LifecycleError } from "./errors.js";
import { header } from "./headers.js";
import { lifecycleKinds, outcomes } from "./support.js";
import { readPath } from "./paths.js";

const { errors, stopReasons } = lifecycleConfig;

interface LongRunningInput extends Omit<LifecycleInput, "dispatch"> {
  readonly dispatch: TrackingDispatch;
  readonly policy: LongRunningPolicy;
  readonly operation_id?: string;
  readonly defer_polling?: boolean;
  readonly single_poll?: boolean;
}

function placeholderPieces(template: string, token: string): readonly [string, string] {
  const [before, after, ...rest] = template.split(token);
  if (before === undefined || after === undefined || rest.length) throw new LifecycleError(errors.invalid_lro_policy);
  return [before, after];
}

function operationUrl(input: LongRunningInput, id: string, result: boolean): string {
  const template = result ? input.policy.result.path : input.policy.status.path;
  const token = input.policy.operation_id_placeholder;
  if (!token || !template.startsWith(shared.paths.separator) || template.startsWith(shared.paths.network_prefix)) throw new LifecycleError(errors.invalid_lro_policy);
  placeholderPieces(template, token);
  const origin = new URL(input.request.url).origin;
  const target = trackingUrl(template.replace(token, encodeURIComponent(id)), input.limits, origin);
  if (target.origin !== origin || target.search) throw new LifecycleError(errors.invalid_lro_policy);
  return target.href;
}

const validId = pattern(shared.patterns.uuid);

function operationId(input: LongRunningInput): string {
  const supplied = input.operation_id ?? header(input.response, input.policy.operation_id_header);
  const location = header(input.response, shared.http.headers.location);
  if (supplied !== undefined) {
    if (!validId.test(supplied)) throw new LifecycleError(errors.invalid_lro_operation_id);
    if (input.operation_id === undefined && location !== undefined && trackingUrl(location, input.limits, new URL(input.request.url).origin).pathname !== new URL(operationUrl(input, supplied, false)).pathname) throw new LifecycleError(errors.invalid_lro_location);
    return supplied;
  }
  if (location === undefined) throw new LifecycleError(errors.lro_operation_id_missing);
  const pieces = placeholderPieces(input.policy.status.path, input.policy.operation_id_placeholder);
  const parsed = trackingUrl(location, input.limits, new URL(input.request.url).origin);
  if (parsed.origin !== new URL(input.request.url).origin || parsed.search || !parsed.pathname.startsWith(pieces[0]) || !parsed.pathname.endsWith(pieces[1])) throw new LifecycleError(errors.invalid_lro_location);
  const encoded = parsed.pathname.slice(pieces[0].length, pieces[1].length ? -pieces[1].length : undefined);
  let id: string;
  try { id = decodeURIComponent(encoded); } catch { throw new LifecycleError(errors.invalid_lro_operation_id); }
  if (!validId.test(id) || parsed.href !== operationUrl(input, id, false)) throw new LifecycleError(errors.invalid_lro_operation_id);
  return id;
}

export function classifyOperationState(policy: Pick<LongRunningPolicy, "state_path" | "pending_values" | "succeeded_values" | "failed_values">, body: unknown): "pending" | "failed" | "succeeded" | "unknown" {
  const { value } = readPath(body, policy.state_path);
  if (policy.pending_values.includes(value)) return "pending";
  if (policy.failed_values.includes(value)) return "failed";
  if (policy.succeeded_values.includes(value)) return "succeeded";
  return "unknown";
}

export async function pollLongRunningOperation(input: LongRunningInput): Promise<LifecycleResult> {
  if (input.variant.lifecycle.kind !== lifecycleKinds.fabric_core_lro) throw new LifecycleError(shared.codes.lro_not_declared);
  let id: string;
  try { id = operationId(input); }
  catch {
    return { response: input.response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.in_progress, stop_reason: stopReasons.location_invalid, follow_up_requests: 0, retry_safe: false };
  }
  let response = input.response;
  let requests = 0;
  let polls = 0;
  let delayMs = delay(response, input.limits, shared.http.headers.retry_after);
  let operationStatus: number | undefined;
  const result = (outcome: LifecycleResult["outcome"], stop: string, operationComplete: boolean, resultComplete: boolean, extra: Partial<LifecycleResult> = {}): LifecycleResult => ({
    response,
    complete: operationComplete && resultComplete,
    operation_complete: operationComplete,
    result_complete: resultComplete,
    outcome,
    stop_reason: stop,
    follow_up_requests: requests,
    retry_safe: false,
    operation_id: id,
    polls_fetched: polls,
    retry_after_ms: delayMs,
    ...(operationStatus === undefined ? {} : { operation_status: operationStatus }),
    ...extra,
  });
  if (input.defer_polling === true) return result(outcomes.in_progress, stopReasons.accepted_deferred, false, false);
  const once = input.single_poll === true;
  for (;;) {
    let url: string;
    try {
      if (!once) await pause(delayMs, input);
      active(input.signal);
      url = operationUrl(input, id, false);
      requests += 1;
    } catch { return result(outcomes.in_progress, stopReasons.poll_unavailable, false, false); }
    try {
      response = await input.dispatch({ method: shared.http.methods.get, url, headers: {} }, input.signal, undefined, input.policy.status);
      polls += 1;
    } catch (error) { return result(outcomes.in_progress, stopReasons.poll_unavailable, false, false, { failed_poll: failureCode(error) }); }
    if (!input.policy.status_http_statuses.includes(response.status)) return result(outcomes.in_progress, stopReasons.poll_refused, false, false, { failed_poll: { response } });
    const state = classifyOperationState(input.policy, response.body);
    if (state === "unknown") return result(outcomes.in_progress, stopReasons.poll_response_invalid, false, false);
    if (state === "pending") {
      delayMs = delay(response, input.limits, shared.http.headers.retry_after);
      if (once) return result(outcomes.in_progress, stopReasons.checked_once, false, false);
      continue;
    }
    operationStatus = response.status;
    if (state === "failed") return result(outcomes.failed, stopReasons.operation_failed, true, true, { retry_after_ms: 0 });
    const expected = input.variant.lifecycle.resultStatus;
    if (expected === undefined) return result(outcomes.completed, stopReasons.succeeded_no_result, true, true, { retry_after_ms: 0 });
    const resultVariant = input.contract.responseVariants.find((variant) => variant.status === expected);
    const schemaStatus = (observed: number): number => input.policy.result_status_aliases[String(observed)] === expected ? expected : observed;
    const download = (observed: number): boolean => schemaStatus(observed) === expected && isBinaryRoot(resultVariant?.root);
    const final = (observed: number): boolean => schemaStatus(observed) === expected && resultVariant !== undefined && resultVariant.root !== null;
    try {
      active(input.signal);
      const url = operationUrl(input, id, true);
      requests += 1;
      response = await input.dispatch({ method: shared.http.methods.get, url, headers: {} }, input.signal, { download, final }, input.policy.result);
    } catch (error) { return result(outcomes.succeeded_result_pending, stopReasons.result_unavailable, true, false, { retry_after_ms: 0, failed_poll: failureCode(error) }); }
    const observed = response.status;
    if (schemaStatus(observed) !== expected) return result(input.policy.transient_result_statuses.includes(observed) ? outcomes.succeeded_result_pending : outcomes.succeeded_result_unavailable, stopReasons.result_refused, true, false, { result_status: observed, retry_after_ms: 0, failed_poll: { response } });
    if (resultVariant === undefined || resultVariant.lifecycle.kind !== lifecycleKinds.terminal) return result(outcomes.succeeded_result_unavailable, stopReasons.result_contract_unavailable, true, false, { result_status: observed, retry_after_ms: 0 });
    if (!isBinaryRoot(resultVariant.root) && (response.body === null || response.body === undefined)) return result(outcomes.succeeded_result_unavailable, stopReasons.result_response_invalid, true, false, { result_status: observed, retry_after_ms: 0 });
    return result(outcomes.completed, stopReasons.succeeded, true, true, { response_contract_status: expected, result_status: observed, retry_after_ms: 0 });
  }
}
