import { utf8Bytes, type LoadedOperationContract } from "../../contracts/index.js";
import type { LifecycleResult } from "../../lifecycle/index.js";
import type { CapabilityExecution, InvocationContext } from "../../ports/index.js";
import { isObject } from "../../shared/json.js";
import { responsesConfig } from "../../responses/config.js";
import { itemsOf, matchingItems, responseCollection, searchablePaths, withItems, type ItemCondition, type ResponseCollection } from "../collection.js";
import { executorConfig } from "./config.js";
import { OperationExecutorError } from "../errors.js";
import { projectResponse, responsePolicy, selectedPaths, type ResponsePolicy } from "../projection.js";
import type { StoredTicket } from "../state.js";
import { run } from "./outcome.js";
import { requestRecord, type ExecutorParts } from "./parts.js";
import type { StoredResponse } from "./response-storage/index.js";
import { declaresText, readLines } from "./response-storage/text.js";
import { inline, scanCollection } from "./response-storage/saved.js";
import { continuationOf, saved, storedBody } from "./stored-read.js";

const codes = executorConfig.codes;
const refusals = responsesConfig.codes.refusals;
const results = executorConfig.results;
const args = executorConfig.arguments;
const { file_in_reply_max_bytes: fileInReplyMaxBytes } = executorConfig.downloads;

type Document = Readonly<Record<string, unknown>>;

function projectedItems(response: unknown, collection: ResponseCollection): number | undefined {
  return isObject(response) ? itemsOf(response.data, collection)?.length : undefined;
}

function shownLines(response: unknown, total: number): Document {
  if (isObject(response) && typeof response.data === "string") return { items: { total, returned: total } };
  return { items: { total, returned: 0 }, next_step: results.more_lines.replace(results.placeholders.total, String(total)) };
}

export async function describeStored(parts: ExecutorParts, result: LifecycleResult, stored: StoredResponse, document: Document, context: InvocationContext, received?: number, inventoryTotal?: number): Promise<Document> {
  const target = stored.target;
  const files = stored.file === undefined ? stored.pages ?? [] : [stored.file];
  if (target === undefined || files.length === 0 || stored.body === undefined && stored.lines === undefined) return document;
  const provider = parts.resolver.providerForPlane(target.contract.plane);
  const operation = await parts.resolver.load(provider, target.contract.spotultraId);
  const handle = parts.results.issue({
    provider, id: target.contract.spotultraId, source_digest: operation.entry.contract_sha256, status: target.status,
    headers: result.response.headers, files, paged: stored.file === undefined,
  }, context);
  if (stored.lines !== undefined) return { ...document, result: handle, ...shownLines(document.response, stored.lines) };
  const variant = target.contract.responseVariants.find((candidate) => candidate.status === target.status);
  const collection = variant === undefined ? undefined : responseCollection(variant);
  const returned = collection === undefined ? undefined : projectedItems(document.response, collection);
  if (received !== undefined) {
    return { ...document, result: handle, ...(returned === undefined ? {} : { items: { total: received, returned } }) };
  }
  const ticket = variant === undefined || collection === undefined ? undefined : parts.results.read(handle, context);
  const countedBody = result.complete || inventoryTotal !== undefined ? stored.body
    : ticket && variant && collection ? await storedBody(parts, ticket, collection, continuationOf(variant)) : undefined;
  const total = inventoryTotal ?? (collection === undefined ? undefined : itemsOf(countedBody, collection)?.length);
  if (inventoryTotal !== undefined && returned === undefined) return { ...document, result: handle, items: { total: inventoryTotal, returned: 0 } };
  if (total === undefined || returned === undefined) return { ...document, result: handle };
  const more = returned < total ? { next_step: results.more.replace(results.placeholders.returned, String(returned)).replace(results.placeholders.total, String(total)) } : {};
  return { ...document, result: handle, items: { total, returned }, ...more };
}

async function storedSelection(
  parts: ExecutorParts, ticket: StoredTicket, collection: ResponseCollection | undefined, continuation: readonly string[],
  conditions: readonly ItemCondition[], search: string | undefined, searchable: readonly string[], offset: number, limit: number, signal?: AbortSignal,
): Promise<{ body: unknown; total?: number; matched?: number }> {
  const selected: unknown[] = [];
  let metadata: unknown;
  let total = 0;
  let matched = 0;
  for (const [index, file] of ticket.files.entries()) {
    const body = collection === undefined ? await inline(parts, file, signal) : await scanCollection(parts, file, collection, (_body, items) => {
      const hits = conditions.length || search !== undefined ? matchingItems(items, collection, conditions, search, searchable) : items;
      total += items.length;
      const start = Math.max(0, offset - matched);
      const end = Math.min(hits.length, start + limit - selected.length);
      for (let i = start; i < end; i++) selected.push(hits[i]);
      matched += hits.length;
    }, signal);
    if (body === undefined) throw new OperationExecutorError(codes.api_response_invalid);
    const records = collection === undefined ? undefined : itemsOf(body, collection);
    if (collection === undefined || records === undefined && !(ticket.paged && isObject(body))) {
      if (conditions.length || search !== undefined || offset > 0) throw new OperationExecutorError(refusals.invalid_projection_request);
      return { body };
    }
    if (index === 0) {
      const first = ticket.paged && isObject(body) ? Object.fromEntries(Object.entries(body).filter(([name]) => !continuation.includes(name))) : body;
      metadata = withItems(first, collection, selected);
    }
  }
  return { body: metadata, total, matched };
}

function countsOf(total: number, matched: number, offset: number, returned: number): Document {
  return { items: { total, matched, offset, returned, ...(offset + returned < matched ? { next_offset: offset + returned } : {}) } };
}

async function storedLines(parts: ExecutorParts, ticket: StoredTicket, contract: LoadedOperationContract, policy: ResponsePolicy, search: string | undefined, offset: number, signal?: AbortSignal): Promise<Document> {
  const file = ticket.files[0]!;
  const frame = await projectResponse(parts.input, contract, { status: ticket.status, headers: ticket.headers, body: "" }, new Map(), policy, { status: ticket.status });
  const maxBytes = Math.min(fileInReplyMaxBytes, policy.maxBytes) - utf8Bytes(JSON.stringify(frame));
  const page = await readLines(parts.input.downloads, file, { ...(search === undefined ? {} : { search }), offset, maxItems: policy.maxItems, maxBytes }, signal);
  return { response: { ...frame, data: page.data, truncated: page.cut }, ...countsOf(page.total, page.matched, offset, page.returned), truncated: page.cut };
}

function conditionsOf(input: Record<string, unknown>, allowed: readonly string[]): readonly ItemCondition[] {
  const where = input[args.where] ?? [];
  if (!Array.isArray(where)) throw new OperationExecutorError(refusals.invalid_projection_request);
  return where.map((entry) => {
    const path = isObject(entry) ? entry[args.condition.path] : undefined;
    if (!isObject(entry) || typeof path !== "string" || !allowed.includes(path)) throw new OperationExecutorError(refusals.invalid_projection_request);
    const contains = entry[args.condition.contains];
    if (typeof contains === "string") return { path, contains };
    const equals = entry[args.condition.equals];
    if (equals === undefined) throw new OperationExecutorError(refusals.invalid_projection_request);
    return { path, equals };
  });
}

export function read(parts: ExecutorParts, request: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution> {
  return run(parts, request, async () => {
    const input = requestRecord(request);
    const { ticket, operation, variant } = await saved(parts, input[args.result], context);
    const stated = responsePolicy(input, parts.input);
    const policy = { ...stated, select: selectedPaths(operation.contract, stated.select, { status: ticket.status }) };
    const offset = input[args.offset] ?? 0;
    const search = input[args.search];
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || search !== undefined && typeof search !== "string") throw new OperationExecutorError(refusals.invalid_projection_request);
    const collection = responseCollection(variant);
    const searchable = collection === undefined ? [] : searchablePaths(variant, collection);
    const conditions = conditionsOf(input, searchable);
    if (declaresText(variant)) return { plane: ticket.provider, id: ticket.id, result: input[args.result], ...await storedLines(parts, ticket, operation.contract, policy, search, offset, signal) };
    const selection = await storedSelection(parts, ticket, collection, continuationOf(variant), conditions, search, searchable, offset, policy.maxItems, signal);
    const response = await projectResponse(parts.input, operation.contract, { status: ticket.status, headers: ticket.headers, body: selection.body }, operation.enums, policy, { status: ticket.status, ...(signal ? { signal } : {}) });
    const returned = collection === undefined ? undefined : projectedItems(response, collection);
    const { total, matched } = selection;
    const counted = total === undefined || matched === undefined || returned === undefined ? {} : countsOf(total, matched, offset, returned);
    return { plane: ticket.provider, id: ticket.id, result: input[args.result], response, ...counted, truncated: response.truncated === true };
  });
}
