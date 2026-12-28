import type { DispatcherRun } from "./dispatcher.js";
import { executionLane } from "./identity.js";
import { catalogConfig } from "../catalog/config.js";
import { contractsConfig } from "../contracts/config.js";
import { lifecycleConfig } from "../lifecycle/config.js";
import { digestHex } from "../shared/digest.js";
import { isStreamed } from "./content.js";
import { statedWait, type LifecycleResult, type ReconciliationTracking } from "../lifecycle/index.js";
import type { ComposeAttempt, ComposedInvocation, DownloadedFile, InvocationContext, InvocationContinuation, InvocationOutcome, InvocationStatus, InvocationTarget, InvokeOptions, OperationExecutorInput, OperationInvoker, ReadStop } from "../ports/index.js";
import { RequestCompositionError } from "../requests/index.js";
import { shared } from "../shared/config.js";
import { composeOperation, requireOperationDigest } from "./compose.js";
import { fileValues, type FilePreparation } from "./executor/files.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import type { ExecutorParts, SendPlan } from "./executor/parts.js";
import { describeStored } from "./executor/stored.js";
import { createPager, finish, store } from "./executor/result.js";
import { operationLifecycle, preconditionRequest, type AppliedPrecondition } from "./lifecycle.js";
import { isBinaryResponse, isFinalResponse, responsePolicy, selectedPaths, type ResponsePolicy } from "./projection.js";
import type { ComposedTicket } from "./state.js";
import { createOperationTransport, type TransportObservation } from "./transport.js";
import { responseOverlay } from "./wire.js";
import { verifyLinkedDigests } from "./links.js";
import { dispatchWrite, headerTracking, withVerifiedPoll } from "./write-guard.js";
import { appliedWrite, followedWrite, requestDigest, uncertainOutcome, writeKey, decision } from "./uncertain.js";
import { withScopeAdvice } from "./scopes.js";
import { serviceError } from "./service-error.js";

const codes = executionConfig.codes;
const settings = executionConfig.invoke;
const statuses = settings.statuses;
const args = executionConfig.arguments;
const outcomes = lifecycleConfig.outcomes;
const effects = catalogConfig.effects;

function errorDetails(error: unknown): Readonly<Record<string, unknown>> {
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : codes.executor_failure;
  if (error instanceof OperationExecutorError) return { code, ...error.details };
  if (error instanceof RequestCompositionError) return { code, violations: error.violations, ...(error.reason === undefined ? {} : { message: error.reason }), ...error.details };
  return { code };
}

function statusOf(result: LifecycleResult): InvocationStatus {
  switch (result.outcome) {
    case outcomes.completed: return (result.complete ? statuses.completed : statuses.in_progress) as InvocationStatus;
    case outcomes.succeeded_result_unavailable: return statuses.completed as InvocationStatus;
    case outcomes.succeeded_result_pending: return (result.next_read === undefined ? statuses.in_progress : statuses.completed) as InvocationStatus;
    case outcomes.accepted_untrackable: return statuses.accepted as InvocationStatus;
    case outcomes.failed: return statuses.failed as InvocationStatus;
    default: return statuses.in_progress as InvocationStatus;
  }
}

function retryAfter(input: OperationExecutorInput, value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  return statedWait({ status: settings.throttled_status, headers: { [shared.http.headers.retry_after]: value }, body: null }, input.lifecycle, shared.http.headers.retry_after);
}

function stopOf(input: OperationExecutorInput, result: LifecycleResult): ReadStop {
  const failed = result.failed_page;
  const pageError = failed?.response !== undefined ? serviceError(failed.response, input.limits, input.diagnostics) : failed?.code !== undefined ? { code: failed.code } : undefined;
  const wait = retryAfter(input, pageError?.retry_after);
  return {
    reason: result.stop_reason, pages: result.pages_fetched ?? 0, throttled: failed?.response?.status === settings.throttled_status,
    ...(wait === undefined ? {} : { retry_after_ms: wait }), ...(pageError === undefined ? {} : { page_error: pageError }),
  };
}

function projected(project: Record<string, unknown>, local: ExecutorParts, ticket: ComposedTicket): ResponsePolicy {
  const stated = responsePolicy(project, local.input);
  return { ...stated, select: selectedPaths(ticket.operation.contract, stated.select, { lenient: true }) };
}

function reviewDigest(ticket: ComposedTicket, displayDigest: string): string {
  const { body, headers, method, url } = ticket.request;
  const content = isStreamed(body)
    ? body.parts.map((part) => part instanceof Uint8Array ? digestHex(part) : [part.location, part.bytes, part.sha256, part.written, part.wire_bytes, ...(part.fill === undefined ? [] : [Object.entries(part.fill)])])
    : body === undefined ? null : digestHex(body);
  return digestHex(JSON.stringify([ticket.operation.entry.contract_sha256, Object.entries(ticket.linked).sort(), method, url, headers, content, displayDigest]));
}

export function createOperationInvoker(parts: ExecutorParts, run: DispatcherRun): OperationInvoker {
  const tickets = new WeakMap<ComposedInvocation, ComposedTicket>();
  const preparations = new WeakMap<object, FilePreparation>();
  function withLimits(options: InvokeOptions): ExecutorParts {
    if (options.read_limits === undefined) return parts;
    return { ...parts, input: { ...parts.input, lifecycle: { ...parts.input.lifecycle, ...options.read_limits } } };
  }
  function failure(input: OperationExecutorInput, ticket: ComposedTicket, observation: TransportObservation, error: unknown, signal?: AbortSignal): InvocationOutcome {
    const raw = errorDetails(error);
    const details = { ...withScopeAdvice(raw, observation.granted), ...observation.retry_decision, ...appliedWrite(observation, raw) };
    const write = ticket.operation.entry.effect === effects.write;
    const sent = write ? observation.write_attempted === true || observation.successful_write_response || observation.earlier_write_verified === true : observation.attempted > 0;
    const httpStatus = typeof details.http_status === "number" ? details.http_status : undefined;
    let status: InvocationStatus;
    if (!sent) status = statuses.refused as InvocationStatus;
    else if (observation.successful_write_response && signal?.aborted === true) status = statuses.in_progress as InvocationStatus;
    else if (observation.successful_write_response || observation.earlier_write_verified) status = (httpStatus === contractsConfig.bounds.accepted_status ? statuses.accepted : statuses.completed) as InvocationStatus;
    else if (uncertainOutcome(write, observation, details)) status = statuses.uncertain as InvocationStatus;
    else if (httpStatus === settings.throttled_status) status = statuses.throttled as InvocationStatus;
    else status = statuses.failed as InvocationStatus;
    const wait = retryAfter(input, details.retry_after);
    return { status, sent, ...(httpStatus === undefined ? {} : { http_status: httpStatus }), error: details, ...(wait === undefined ? {} : { retry_after_ms: wait }) };
  }
  async function complete(local: ExecutorParts, ticket: ComposedTicket, composed: ComposedInvocation, status: number, result: LifecycleResult, context: InvocationContext, options: InvokeOptions, signal?: AbortSignal, pages: readonly DownloadedFile[] = [], precondition?: AppliedPrecondition): Promise<InvocationOutcome> {
    const plan: SendPlan = { operation: ticket.operation, policy: options.project === undefined ? ticket.policy : { ...ticket.policy, ...projected(options.project, local, ticket) }, linked: ticket.linked, ...(precondition === undefined ? {} : { precondition }) };
    const binary = isBinaryResponse(ticket.operation.contract, status);
    const stored = await store(local, plan, result, signal, pages);
    const body = stored.body;
    if (stored.file !== undefined && body === undefined && !binary) throw new OperationExecutorError(codes.api_response_invalid, { http_status: result.response.status, download: stored.file });
    const finished = options.project === undefined && !binary ? undefined : await finish(local, plan, status, result, context, signal, stored);
    const document = finished === undefined || stored.lines === undefined ? finished : await describeStored(local, result, stored, finished, context);
    const outcome = statusOf(result);
    const continuation: InvocationContinuation | undefined = outcome === statuses.in_progress && (result.operation_id !== undefined || result.tracking !== undefined)
      ? { composed, status, ...(result.operation_id === undefined ? {} : { operation_id: result.operation_id }), ...(result.tracking === undefined ? {} : { tracking: result.tracking }) }
      : undefined;
    const readStop = result.pages_fetched !== undefined && !result.complete ? stopOf(local.input, result) : undefined;
    return {
      status: outcome, sent: true, http_status: result.response.status, body, headers: result.response.headers, complete: result.complete,
      ...(outcome === statuses.accepted && result.operation_complete ? { ended: true } : {}),
      ...(result.retry_after_ms === undefined ? {} : { retry_after_ms: result.retry_after_ms }),
      ...(result.located === undefined ? {} : { located: result.located }),
      ...(document === undefined ? {} : { result: document }),
      ...(continuation === undefined ? {} : { continuation }),
      ...(readStop === undefined ? {} : { read_stop: readStop }),
      ...(result.pages_fetched === undefined ? {} : { pages: result.pages_fetched }),
    };
  }
  async function attempt(composed: ComposedInvocation, options: InvokeOptions, signal: AbortSignal | undefined, step: (local: ExecutorParts, ticket: ComposedTicket, observation: TransportObservation) => Promise<InvocationOutcome>): Promise<InvocationOutcome> {
    const ticket = tickets.get(composed);
    if (ticket === undefined) return { status: statuses.refused as InvocationStatus, sent: false, error: { code: codes.digest_unknown } };
    return run(async (dispatcher) => {
      const local = { ...withLimits(options), dispatcher };
      const observation: TransportObservation = { attempted: 0, successful_write_response: false, downloads: [] };
      try {
        requireOperationDigest({ [args.operation_sha256]: ticket.operation.entry.contract_sha256 }, await local.resolver.load(ticket.operation.entry.provider, ticket.operation.entry.reference_id));
        await verifyLinkedDigests(ticket.linked, local.resolver);
        return await step(local, ticket, observation);
      } catch (error) {
        return failure(local.input, ticket, observation, error, signal);
      } finally {
        await Promise.all(observation.downloads.map((body) => body.cancel().catch(() => undefined)));
      }
    });
  }
  const invoker: OperationInvoker = {
    async compose(target: InvocationTarget): Promise<ComposeAttempt> {
      try {
        const request = target.review;
        let preparation = request === undefined ? undefined : preparations.get(request.state);
        if (request !== undefined && preparation === undefined) {
          preparation = new Map();
          preparations.set(request.state, preparation);
        }
        const review = request === undefined ? undefined : { request, preparation: preparation! };
        const local = target.from_file === undefined ? undefined : await fileValues(parts, await parts.resolver.load(target.plane, target.id), target.from_file, target.values, review);
        const ticket = await composeOperation(parts.input, parts.resolver, { [args.plane]: target.plane, [args.id]: target.id, [args.values]: local === undefined ? target.values : { ...target.values, ...local.values } }, undefined, local?.shown, local?.held, request?.key);
        const display = ticket.request.display as unknown as Readonly<Record<string, unknown>>;
        const sha256 = requestDigest(display);
        const composed: ComposedInvocation = Object.freeze({
          plane: target.plane, id: target.id, effect: ticket.operation.entry.effect, display, sha256,
          ...(request === undefined ? {} : { review_sha256: reviewDigest(ticket, sha256) }),
        });
        tickets.set(composed, ticket);
        return { composed };
      } catch (error) {
        return { error: errorDetails(error) };
      }
    },
    send(composed, context, signal, options) {
      return attempt(composed, options, signal, async (local, ticket, observation) => {
        const operation = ticket.operation;
        const dispatch = createOperationTransport(local.input, context, executionLane(ticket.operation), observation, operation.entry.effect === effects.write, local.dispatcher);
        const values = ticket.request.bound_values;
        const { request: prepared, precondition } = await preconditionRequest(local.input, local.resolver, operation, ticket.request, values, dispatch, signal);
        const request = ticket.request.sql_token === undefined ? prepared : { ...prepared, sql_token: ticket.request.sql_token };
        const download = (status: number): boolean => isBinaryResponse(operation.contract, status);
        const final = (status: number): boolean => isFinalResponse(operation.contract, status);
        const response = await dispatchWrite(local, ticket, context, observation, () => dispatch(request, signal, { ...responseOverlay(operation.contract), download, final, headerTracked: headerTracking(ticket) }), signal);
        const pager = createPager(local, { operation, policy: ticket.policy, linked: ticket.linked }, signal);
        const page: typeof pager.page = async (current, number) => {
          const parsed = await pager.page(current, number);
          if (current.body instanceof ReadableStream && observation.downloads.at(-1) === current.body) observation.downloads.pop();
          return parsed;
        };
        const result = await operationLifecycle(local.input, local.resolver, operation, prepared, response, values, withVerifiedPoll(dispatch, observation), { once: observation.earlier_write_verified === true, page, follow: true, ...(signal ? { signal } : {}) });
        return complete(local, ticket, composed, response.status, result, context, options, signal, pager.files, precondition);
      });
    },
    resume(continuation, context, signal, options) {
      return attempt(continuation.composed, options, signal, async (local, ticket, observation) => {
        const operation = ticket.operation;
        const dispatch = createOperationTransport(local.input, context, executionLane(ticket.operation), observation, false, local.dispatcher);
        const tracking = continuation.tracking as ReconciliationTracking | undefined;
        const request = tracking?.request ?? { method: operation.contract.method, url: shared.http.origin_prefix + operation.contract.host, headers: ticket.request.headers };
        const response = { status: continuation.status, headers: {}, body: null };
        const result = await operationLifecycle(local.input, local.resolver, operation, request, response, {}, dispatch, {
          follow: true, ...(signal ? { signal } : {}), ...(continuation.operation_id === undefined ? {} : { operation_id: continuation.operation_id }), ...(tracking === undefined ? {} : { resume: tracking }),
        });
        try { return await complete(local, ticket, continuation.composed, continuation.status, result, context, options, signal); }
        catch (error) {
          followedWrite(observation, operation.entry.effect === effects.write);
          throw error;
        }
      });
    },
    uncertain(composed, context): boolean {
      return invoker.uncertainDecision(composed, context) !== undefined;
    },
    uncertainDecision(composed, context) {
      const id = [composed.plane, composed.id].join(shared.paths.separator);
      const attempt = parts.uncertain.get(context, writeKey(id, composed.display));
      return attempt && { ...decision(attempt), operation: id };
    },
    async *files(named) {
      if ("folder" in named) { yield* parts.input.files.list(named.folder); return; }
      for (const path of named.files) yield await parts.input.files.find(path);
    },
    release(composed: ComposedInvocation): void {
      const ticket = tickets.get(composed);
      if (ticket !== undefined) void parts.release(ticket);
      tickets.delete(composed);
    },
  };
  return Object.freeze(invoker);
}
