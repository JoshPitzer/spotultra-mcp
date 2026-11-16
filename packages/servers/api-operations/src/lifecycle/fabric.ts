import { isBinaryRoot } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import type { FabricLroPolicy, LifecycleInput, LifecycleResult, LifecycleResponse } from "./types.js";
import { active, cleanHttps, clock, deadlineSignal, delay, failureCode, header, LifecycleError, pause, readPath } from "./support.js";

const { errors, fabric, stopReasons } = lifecycleConfig;

export interface FabricLroInput extends LifecycleInput {
  readonly policy: FabricLroPolicy;
  readonly operation_id?: string;
  readonly defer_polling?: boolean;
  readonly single_poll?: boolean;
}

function placeholderPieces(template: string, token: string): readonly [string, string] {
  const [before, after, ...rest] = template.split(token);
  if (before === undefined || after === undefined || rest.length) throw new LifecycleError(errors.invalid_lro_policy);
  return [before, after];
}

function operationUrl(input: FabricLroInput, id: string, result: boolean): string {
  const template = result ? input.policy.result_path_template : input.policy.status_path_template;
  const token = input.policy.operation_id_placeholder;
  if (!token || !template.startsWith(shared.paths.separator) || template.startsWith(shared.paths.network_prefix)) throw new LifecycleError(errors.invalid_lro_policy);
  placeholderPieces(template, token);
  const origin = new URL(input.request.url).origin;
  const target = cleanHttps(template.replace(token, encodeURIComponent(id)), input.limits.max_continuation_uri_bytes, origin);
  if (target.origin !== origin || target.search) throw new LifecycleError(errors.invalid_lro_policy);
  return target.href;
}

function operationId(input: FabricLroInput): string {
  let pattern: RegExp;
  try { pattern = new RegExp(fabric.operation_id_pattern_prefix + input.policy.operation_id_pattern + fabric.operation_id_pattern_suffix, fabric.operation_id_pattern_flags); } catch { throw new LifecycleError(errors.invalid_lro_policy); }
  const supplied = input.operation_id ?? header(input.response, input.policy.operation_id_header);
  const location = header(input.response, shared.http.headers.location);
  if (supplied !== undefined) {
    if (!pattern.test(supplied)) throw new LifecycleError(errors.invalid_lro_operation_id);
    if (input.operation_id === undefined && location !== undefined && cleanHttps(location, input.limits.max_continuation_uri_bytes, new URL(input.request.url).origin).pathname !== new URL(operationUrl(input, supplied, false)).pathname) throw new LifecycleError(errors.invalid_lro_location);
    return supplied;
  }
  if (location === undefined) throw new LifecycleError(errors.lro_operation_id_missing);
  const pieces = placeholderPieces(input.policy.status_path_template, input.policy.operation_id_placeholder);
  const parsed = cleanHttps(location, input.limits.max_continuation_uri_bytes, new URL(input.request.url).origin);
  if (parsed.origin !== new URL(input.request.url).origin || parsed.search || !parsed.pathname.startsWith(pieces[0]) || !parsed.pathname.endsWith(pieces[1])) throw new LifecycleError(errors.invalid_lro_location);
  const encoded = parsed.pathname.slice(pieces[0].length, pieces[1].length ? -pieces[1].length : undefined);
  let id: string;
  try { id = decodeURIComponent(encoded); } catch { throw new LifecycleError(errors.invalid_lro_operation_id); }
  if (!pattern.test(id) || parsed.href !== operationUrl(input, id, false)) throw new LifecycleError(errors.invalid_lro_operation_id);
  return id;
}

export async function pollFabricOperation(input: FabricLroInput): Promise<LifecycleResult> {
  if (input.variant.lifecycle.kind !== "fabric_core_lro") throw new LifecycleError(shared.codes.lro_not_declared);
  let id: string;
  try { id = operationId(input); }
  catch {
    return { response: input.response, complete: false, operation_complete: false, result_complete: false, outcome: "in_progress", stop_reason: stopReasons.location_invalid, follow_up_requests: 0, retry_safe: false };
  }
  const now = clock(input);
  let started: number;
  try { started = now(); }
  catch {
    return { response: input.response, complete: false, operation_complete: false, result_complete: false, outcome: "in_progress", stop_reason: stopReasons.time_limit, follow_up_requests: 0, retry_safe: false, operation_id: id };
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
  if (input.defer_polling === true) return result("in_progress", stopReasons.accepted_deferred, false, false);
  const once = input.single_poll === true;
  for (;;) {
    if (polls >= input.limits.max_polls) return result("in_progress", stopReasons.max_polls, false, false);
    let time: number;
    try { time = now(); } catch { return result("in_progress", stopReasons.time_limit, false, false); }
    if (time < started || time - started + (once ? 0 : delayMs) >= input.limits.max_duration_ms) return result("in_progress", stopReasons.time_limit, false, false);
    let url: string;
    let signal: AbortSignal;
    try {
      if (!once) await pause(delayMs, input);
      active(input.signal);
      const beforeDispatch = now();
      if (beforeDispatch < started || beforeDispatch - started >= input.limits.max_duration_ms) return result("in_progress", stopReasons.time_limit, false, false);
      url = operationUrl(input, id, false);
      requests += 1;
      signal = deadlineSignal(input.signal, input.limits.max_duration_ms - (now() - started));
    } catch { return result("in_progress", stopReasons.poll_unavailable, false, false); }
    try {
      response = await input.dispatch({ method: shared.http.methods.get, url, headers: {} }, signal);
      polls += 1;
    } catch (error) { return result("in_progress", stopReasons.poll_unavailable, false, false, { failed_poll: failureCode(error) }); }
    if (!input.policy.status_http_statuses.includes(response.status)) return result("in_progress", stopReasons.poll_refused, false, false, { failed_poll: { response } });
    const state = readPath(response.body, input.policy.state_path);
    if (!state.present) return result("in_progress", stopReasons.poll_response_invalid, false, false);
    if (input.policy.pending_values.some((value) => value === state.value)) {
      delayMs = delay(response, input.limits, shared.http.headers.retry_after);
      if (once) return result("in_progress", stopReasons.checked_once, false, false);
      continue;
    }
    const failed = input.policy.failed_values.some((value) => value === state.value);
    const succeeded = input.policy.succeeded_values.some((value) => value === state.value);
    if (!failed && !succeeded) return result("in_progress", stopReasons.poll_response_invalid, false, false);
    operationStatus = response.status;
    if (failed) return result("failed", stopReasons.operation_failed, true, true, { retry_after_ms: 0 });
    const expected = input.variant.lifecycle.resultStatus;
    if (expected === undefined) return result("completed", stopReasons.succeeded_no_result, true, true, { retry_after_ms: 0 });
    const resultVariant = input.contract.responseVariants.find((variant) => variant.status === expected);
    const schemaStatus = (observed: number): number => input.policy.result_status_aliases[String(observed)] === expected ? expected : observed;
    const download = (observed: number): boolean => schemaStatus(observed) === expected && isBinaryRoot(resultVariant?.root);
    const final = (observed: number): boolean => schemaStatus(observed) === expected && resultVariant !== undefined && resultVariant.root !== null;
    try {
      active(input.signal);
      if (now() - started >= input.limits.max_duration_ms) return result("succeeded_result_pending", stopReasons.time_limit, true, false);
      const url = operationUrl(input, id, true);
      requests += 1;
      response = await input.dispatch({ method: shared.http.methods.get, url, headers: {} }, deadlineSignal(input.signal, input.limits.max_duration_ms - (now() - started)), { download, final });
    } catch (error) { return result("succeeded_result_pending", stopReasons.result_unavailable, true, false, { retry_after_ms: 0, failed_poll: failureCode(error) }); }
    const observed = response.status;
    if (schemaStatus(observed) !== expected) return result(input.policy.transient_result_statuses.includes(observed) ? "succeeded_result_pending" : "succeeded_result_unavailable", stopReasons.result_refused, true, false, { result_status: observed, retry_after_ms: 0, failed_poll: { response } });
    if (resultVariant === undefined || resultVariant.lifecycle.kind !== "terminal") return result("succeeded_result_unavailable", stopReasons.result_contract_unavailable, true, false, { result_status: observed, retry_after_ms: 0 });
    if (resultVariant.root !== null && !isBinaryRoot(resultVariant.root) && (response.body === null || response.body === undefined)) return result("succeeded_result_unavailable", stopReasons.result_response_invalid, true, false, { result_status: observed, retry_after_ms: 0 });
    return result("completed", stopReasons.succeeded, true, true, { response_contract_status: expected, result_status: observed, retry_after_ms: 0 });
  }
}
