import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as timer } from "node:timers/promises";
import { createCorpusExecutor, executorSettings, isObject, randomHex, type InvocationContext, type JsonObject, type OperationCorpus, type OperationCredentialSource, type OperationExecutor, type ReplacingWriter } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { rawFolder } from "../layout/paths.js";
import { errors, refuse, stepError, type StepError } from "../shared/errors.js";
import { operationsConfig } from "./config.js";
import type { ConfiguredOperation, OperationIdentities, OperationIdentity } from "./table.js";

const { executor: outcomes, item_not_found: notFound, collection_member: collection, failure_details: failureDetails } = operationsConfig;
const encoding = layoutConfig.encoding as BufferEncoding;

export interface CallEnvironment {
  readonly uncertain_root?: string;
  readonly corpus: OperationCorpus;
  readonly credentials: OperationCredentialSource;
  readonly invocation: () => Promise<InvocationContext>;
  readonly downloads: ReplacingWriter;
  readonly identities: OperationIdentities;
  readonly redact: (value: JsonObject) => JsonObject;
  readonly fetch?: typeof fetch;
  readonly sleep?: Sleep;
}

export interface Call {
  readonly executor: OperationExecutor;
  readonly context: InvocationContext;
  readonly identities: OperationIdentities;
  readonly redact: (value: JsonObject) => JsonObject;
  readonly sleep: Sleep;
}

export type Sleep = (milliseconds: number, signal?: AbortSignal) => Promise<void>;

export interface Reply {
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

async function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  await timer(milliseconds, undefined, signal === undefined ? {} : { signal });
}

export async function withCall<T>(environment: CallEnvironment, filesRoot: string | undefined, work: (call: Call) => Promise<T>): Promise<T> {
  const raw = rawFolder(randomHex(layoutConfig.raw_folder_bytes));
  const executor = createCorpusExecutor({
    corpus: environment.corpus,
    ...(environment.uncertain_root === undefined ? {} : { uncertain_root: environment.uncertain_root }),
    downloads_root: await environment.downloads.make(raw),
    ...(filesRoot === undefined ? {} : { files_root: filesRoot }),
    credentials: environment.credentials,
    ...(environment.fetch === undefined ? {} : { fetch: environment.fetch }),
    ...(environment.sleep === undefined ? {} : { sleep: environment.sleep }),
  });
  try { return await work({ executor, context: await environment.invocation(), identities: environment.identities, redact: environment.redact, sleep: environment.sleep ?? defaultSleep }); }
  finally {
    await executor.close();
    await environment.downloads.remove(raw);
  }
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

function reply(call: Call, outcome: string, text: string): Reply {
  const document = parsed(text);
  if (outcome !== outcomes.succeeded && document.successful_write_response === true) throw new ReplyUnread(unread(document));
  const lifecycle = document.outcome;
  const ok = outcome === outcomes.succeeded && lifecycle !== outcomes.failed && lifecycle !== outcomes.in_progress;
  const inProgress = outcome === outcomes.succeeded && lifecycle === outcomes.in_progress;
  return {
    ok,
    in_progress: inProgress,
    uncertain: document.outcome_uncertain === true,
    document,
    failure: ok || inProgress ? {} : call.redact(document),
  };
}

export async function read(call: Call, operation: ConfiguredOperation, values: Readonly<Record<string, unknown>>): Promise<Reply> {
  const sent = await call.executor.send({ ...target(call, operation), values }, call.context);
  return reply(call, sent.outcome, sent.text);
}

export async function write(call: Call, operation: ConfiguredOperation, values: Readonly<Record<string, unknown>>, fromFile?: JsonObject, deferred = false): Promise<Reply> {
  const composed = await call.executor.compose({ ...target(call, operation), values, ...(fromFile === undefined ? {} : { from_file: fromFile }) }, call.context);
  const composition = reply(call, composed.outcome, composed.text);
  if (composition.document.earlier_write_verified === true) return composition;
  if (composed.outcome !== outcomes.succeeded || typeof composition.document.digest !== "string") return { ...composition, ok: false, in_progress: false };
  const sent = await call.executor.send({ digest: composition.document.digest, ...(deferred ? { wait_for_completion: false } : {}) }, call.context);
  return reply(call, sent.outcome, sent.text);
}

export async function waitOperation(call: Call, operation: ConfiguredOperation, operationId: string): Promise<Reply> {
  for (;;) {
    const sent = await call.executor.send({ ...target(call, operation), lro_operation_id: operationId }, call.context);
    const answer = reply(call, sent.outcome, sent.text);
    if (!answer.in_progress) return answer;
  }
}

async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, encoding));
}

export async function body(answer: Reply): Promise<unknown> {
  const download = answer.document.download;
  const response = answer.document.response;
  if (isObject(download) && typeof download.path === "string") {
    const pages = download[outcomes.download_files];
    if (Array.isArray(pages)) {
      const items: unknown[] = [];
      for (const page of pages) {
        if (typeof page !== "string") continue;
        const value = await json(join(download.path, page));
        if (isObject(value) && Array.isArray(value[collection])) items.push(...value[collection] as unknown[]);
      }
      return { [collection]: items };
    }
    return json(download.path);
  }
  return isObject(response) ? response.data : undefined;
}

export async function list(answer: Reply): Promise<readonly unknown[]> {
  const value = await body(answer);
  return isObject(value) && Array.isArray(value[collection]) ? value[collection] as unknown[] : [];
}

export function notFoundReply(answer: Reply): boolean {
  return answer.document.http_status === notFound.http_status && notFound.codes.includes(String(answer.document.error_code));
}

export function tenantMessage(answer: Reply): string | undefined {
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
  if (notFoundReply(answer)) return withDetails(stepError(errors.item_not_found), answer);
  const failed = stepError(errors.operation_failed);
  return withDetails({ code: failed.code, message: tenantMessage(answer) ?? failed.message }, answer);
}

export function lroPolicy(): { readonly pending_values: readonly string[]; readonly succeeded_values: readonly string[]; readonly failed_values: readonly string[]; readonly state_path: string } {
  const provider = executorSettings.providers[operationsConfig.lro.provider as keyof typeof executorSettings.providers] as { readonly lifecycle?: Readonly<Record<string, unknown>> };
  return provider.lifecycle?.[operationsConfig.lro.kind] as { readonly pending_values: readonly string[]; readonly succeeded_values: readonly string[]; readonly failed_values: readonly string[]; readonly state_path: string };
}

export function lifecycleDelay(): number {
  return executorSettings.lifecycle.default_delay_ms;
}
