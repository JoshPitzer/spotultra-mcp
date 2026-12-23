import { readFile } from "node:fs/promises";
import { createCorpusExecutor, createReplacingWriter, randomHex, refusedStatus, shared, valueAt, type CapabilityExecution, type CatalogEntry, type InvocationContext, type JsonObject, type JsonValue, type OperationCorpus, type OperationCredentialSource, type OperationExecutor } from "@spotultra/server-core";
import { ResultUnread } from "../shared/errors.js";
import { exactJson } from "../tables/exact-json.js";
import { runningConfig } from "./config.js";
import { changes, outcomes, reasonOf, shownDetails, type Failure } from "./outcome.js";

const { outcomes: settings, raw } = runningConfig;

export interface OperationDependencies {
  readonly corpus: OperationCorpus;
  readonly downloads_root: string;
  readonly uncertain_root?: string;
  readonly credentials: OperationCredentialSource;
  readonly fetch?: typeof fetch;
}

interface OperationCall {
  readonly operation: CatalogEntry;
  readonly input: JsonObject;
  readonly approval?: string | undefined;
  readonly context: InvocationContext;
  readonly signal: AbortSignal | undefined;
}

export type OperationReply = { readonly body: JsonValue } | { readonly failure: Failure; readonly code: string; readonly document: JsonObject };

function failureOutcome({ metrics: { count, statusCode: status } }: CapabilityExecution, document: JsonObject, effect: string): Failure["outcome"] {
  if (document.outcome_uncertain === true || document.retry_confirmation !== undefined) return outcomes.unknown;
  if (count === 0) return outcomes.refused;
  if (settings.rejected.statuses.includes(status)) return outcomes.answered;
  return changes(effect) || refusedStatus(status) ? outcomes.refused : outcomes.unknown;
}

async function bodyOf(document: JsonObject): Promise<JsonValue> {
  const path = valueAt(document, [settings.document.download, settings.document.path]);
  if (typeof path === "string") {
    try { return exactJson(await readFile(path, shared.text.encoding as BufferEncoding)); }
    catch (error) { throw new ResultUnread(reasonOf(error)); }
  }
  const body = valueAt(document, [settings.document.response, settings.document.data]);
  if (body === undefined) throw new ResultUnread(settings.document.missing);
  return body as JsonValue;
}

async function replyOf(sent: CapabilityExecution, effect: string): Promise<OperationReply> {
  const document = JSON.parse(sent.text) as JsonObject;
  if (sent.code === null) return { body: await bodyOf(document) };
  const text = [document.error_message, document.message].find((value) => typeof value === "string") ?? sent.code;
  if (document.successful_write_response === true) throw new ResultUnread(text);
  return { failure: { outcome: failureOutcome(sent, document, effect), text, details: shownDetails(document, sent.code) }, code: sent.code, document };
}

export async function callOperation(dependencies: OperationDependencies, { operation, input, approval, context, signal }: OperationCall): Promise<OperationReply> {
  const { corpus, credentials, downloads_root: root, uncertain_root: uncertain, fetch } = dependencies;
  const files = createReplacingWriter(root);
  const folder = [raw.folder, randomHex(raw.random_bytes)];
  let executor: OperationExecutor | undefined;
  try {
    executor = createCorpusExecutor({ corpus, credentials, downloads_root: await files.make(folder), ...(uncertain === undefined ? {} : { uncertain_root: uncertain }), ...(fetch === undefined ? {} : { fetch }) });
    return await replyOf(await executor.send({ plane: operation.provider, id: operation.reference_id, values: input, ...(approval === undefined ? {} : { retry_confirmation: approval }) }, context, signal), operation.effect);
  } finally {
    await Promise.allSettled([executor?.close()]);
    await Promise.allSettled([files.remove(folder)]);
  }
}
