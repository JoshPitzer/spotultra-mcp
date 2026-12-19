import { isObject, type InvocationContext, type JsonObject, type OperationExecutor, type Sleep } from "@spotultra/server-core";
import type { CliPolicies } from "./policies.js";
import type { OperationStatusClassifier, PollingPolicy } from "./lifecycle.js";
import type { DownloadedArtifactReader } from "./artifacts.js";
import { errors, refuse, stepError, type StepError } from "../shared/errors.js";
import { operationsConfig } from "./config.js";
import type { ConfiguredOperation, OperationIdentities, OperationIdentity, Operations } from "./table.js";

const { executor: outcomes, failure_details: failureDetails } = operationsConfig;

interface CallSession {
  readonly executor: OperationExecutor;
  readonly context: InvocationContext;
  readonly sleep: Sleep;
}

interface CallSessionFactory {
  withSession<T>(filesRoot: string | undefined, work: (session: CallSession) => Promise<T>): Promise<T>;
}

export interface CallEnvironment {
  readonly sessions: CallSessionFactory;
  readonly policies: CliPolicies;
  readonly operationStatus: OperationStatusClassifier;
  readonly polling: PollingPolicy;
  readonly artifacts: DownloadedArtifactReader;
  readonly operations: Operations;
  readonly identities: OperationIdentities;
  readonly redact: (value: JsonObject) => JsonObject;
}

export interface Call extends CallSession {
  readonly policies: CliPolicies;
  readonly operationStatus: OperationStatusClassifier;
  readonly polling: PollingPolicy;
  readonly artifacts: DownloadedArtifactReader;
  readonly operations: Operations;
  readonly identities: OperationIdentities;
  readonly redact: (value: JsonObject) => JsonObject;
}

export interface Reply {
  readonly collection?: string;
  readonly absent?: boolean;
  readonly notFound?: ReturnType<CliPolicies["itemDiagnostics"]["classify"]>;
  readonly ok: boolean;
  readonly in_progress: boolean;
  readonly uncertain: boolean;
  readonly document: JsonObject;
  readonly failure: JsonObject;
}

export class ReplyUnread extends Error {
  constructor(readonly reply: JsonObject) {
    super();
  }
}

export async function withCall<T>(environment: CallEnvironment, filesRoot: string | undefined, work: (call: Call) => Promise<T>): Promise<T> {
  return environment.sessions.withSession(filesRoot, (session) => work({ ...session, policies: environment.policies, operations: environment.operations, operationStatus: environment.operationStatus, polling: environment.polling, artifacts: environment.artifacts, identities: environment.identities, redact: environment.redact }));
}

function target(call: Call, operation: ConfiguredOperation): OperationIdentity {
  const identity = call.identities.get(operation.id);
  if (identity === undefined) refuse(errors.operation_mismatch, operation.id);
  return identity;
}

function parsed(text: string): JsonObject {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : {};
  } catch { return {}; }
}

function unread(document: JsonObject): JsonObject {
  const { code, http_status: status, diagnostic } = document;
  return { ...(code === undefined ? {} : { code }), ...(status === undefined ? {} : { http_status: status }), ...(isObject(diagnostic) ? { diagnostic } : {}) };
}

function reply(call: Call, operation: ConfiguredOperation, outcome: string, text: string): Reply {
  const document = parsed(text);
  if (outcome !== outcomes.succeeded && document.successful_write_response === true) throw new ReplyUnread(unread(document));
  const lifecycle = document.outcome;
  const ok = outcome === outcomes.succeeded && lifecycle !== outcomes.failed && lifecycle !== outcomes.in_progress;
  const inProgress = outcome === outcomes.succeeded && lifecycle === outcomes.in_progress;
  const uncertain = document.outcome_uncertain === true;
  const refused = !ok && !inProgress && !uncertain;
  const absent = refused && call.policies.absence.matches(operation.id, document.http_status, document.error_code);
  const notFound = refused ? call.policies.itemDiagnostics.classify(operation.id, document.http_status, document.error_code) : undefined;
  const collection = call.policies.responses.collection(operation.id);
  return {
    ...(collection === undefined ? {} : { collection }),
    absent, notFound,
    ok,
    in_progress: inProgress,
    uncertain,
    document,
    failure: ok || inProgress ? {} : call.redact(document),
  };
}

export async function read(call: Call, operation: ConfiguredOperation, values: Readonly<Record<string, unknown>>): Promise<Reply> {
  const sent = await call.executor.send({ ...target(call, operation), values }, call.context);
  return reply(call, operation, sent.outcome, sent.text);
}

export async function write(call: Call, operation: ConfiguredOperation, values: Readonly<Record<string, unknown>>, fromFile?: JsonObject, deferred = false): Promise<Reply> {
  const sent = await call.executor.send({ ...target(call, operation), values, ...(fromFile === undefined ? {} : { from_file: fromFile }), ...(deferred ? { wait_for_completion: false } : {}) }, call.context);
  return reply(call, operation, sent.outcome, sent.text);
}

export async function waitOperation(call: Call, operation: ConfiguredOperation, operationId: string): Promise<Reply> {
  for (;;) {
    const sent = await call.executor.send({ ...target(call, operation), lro_operation_id: operationId }, call.context);
    const answer = reply(call, operation, sent.outcome, sent.text);
    if (!answer.in_progress) return answer;
  }
}

export async function body(call: Pick<Call, "artifacts">, answer: Reply): Promise<unknown> {
  return call.artifacts.body(answer.document, answer.collection);
}

export async function list(call: Pick<Call, "artifacts">, answer: Reply, member = answer.collection): Promise<readonly unknown[]> {
  const value = await body(call, answer);
  return member !== undefined && isObject(value) && Array.isArray(value[member]) ? value[member] as unknown[] : [];
}

export function notFoundReply(answer: Reply): boolean {
  return !answer.uncertain && answer.absent === true;
}

function tenantMessage(answer: Reply): string | undefined {
  const document = answer.failure;
  const nested = isObject(document.operation_error) ? document.operation_error : isObject(document.poll_error) ? document.poll_error : undefined;
  const candidates = [document.error_message, nested?.error_message, document.message];
  const found = candidates.find((value): value is string => typeof value === "string" && value.length > 0);
  return found;
}

function withDetails(error: StepError, answer: Reply): StepError {
  const details = Object.fromEntries(failureDetails.flatMap((name) => answer.failure[name] === undefined ? [] : [[name, answer.failure[name]!]]));
  return Object.keys(details).length === 0 ? error : { ...error, details };
}

export function failureOf(answer: Reply): StepError {
  if (answer.uncertain) return withDetails(stepError(errors.uncertain), answer);
  if (answer.notFound !== undefined) return withDetails(stepError(errors[answer.notFound]), answer);
  const failed = stepError(errors.operation_failed);
  return withDetails({ code: failed.code, message: tenantMessage(answer) ?? failed.message }, answer);
}
