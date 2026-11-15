import type { LifecycleResult } from "../../lifecycle/index.js";
import type { CapabilityExecution, InvocationContext } from "../../ports/index.js";
import { isObject } from "../../shared/json.js";
import { itemsOf, matchingItems, responseCollection, searchablePaths, withItems, type ItemCondition, type ResponseCollection } from "../collection.js";
import { requireOperationDigest } from "../compose.js";
import { executionConfig } from "../config.js";
import { OperationExecutorError } from "../errors.js";
import { projectResponse, responsePolicy } from "../projection.js";
import type { StoredTicket } from "../state.js";
import { run } from "./outcome.js";
import { requestRecord, type ExecutorParts } from "./parts.js";
import { inline, type StoredResponse } from "./result.js";

const codes = executionConfig.codes;
const results = executionConfig.results;

type Document = Readonly<Record<string, unknown>>;

function projectedItems(response: unknown, collection: ResponseCollection): number | undefined {
  return isObject(response) ? itemsOf(response.data, collection)?.length : undefined;
}

export async function describeStored(parts: ExecutorParts, result: LifecycleResult, stored: StoredResponse, document: Document, context: InvocationContext): Promise<Document> {
  const target = stored.target;
  const files = stored.file === undefined ? stored.pages ?? [] : [stored.file];
  if (target === undefined || files.length === 0 || stored.body === undefined) return document;
  const provider = parts.resolver.providerForPlane(target.contract.plane);
  const operation = await parts.resolver.load(provider, target.contract.spotultraId);
  const handle = parts.results.issue({
    provider, id: target.contract.spotultraId, source_digest: operation.entry.contract_sha256, status: target.status,
    headers: result.response.headers, files, paged: stored.file === undefined,
  }, context);
  const variant = target.contract.responseVariants.find((candidate) => candidate.status === target.status);
  const collection = variant === undefined ? undefined : responseCollection(variant);
  const total = collection === undefined ? undefined : itemsOf(stored.body, collection)?.length;
  const returned = collection === undefined ? undefined : projectedItems(document.response, collection);
  if (total === undefined || returned === undefined) return { ...document, result: handle };
  const more = returned < total ? { next_step: results.more.replace(results.placeholders.returned, String(returned)).replace(results.placeholders.total, String(total)) } : {};
  return { ...document, result: handle, items: { total, returned }, ...more };
}

async function storedBody(parts: ExecutorParts, ticket: StoredTicket, collection: ResponseCollection | undefined, continuation: readonly string[]): Promise<unknown> {
  const bodies: unknown[] = [];
  for (const file of ticket.files) {
    const body = await inline(parts, file);
    if (body === undefined) throw new OperationExecutorError(codes.api_response_invalid);
    bodies.push(body);
  }
  const first = bodies[0];
  if (!ticket.paged || collection === undefined || !isObject(first)) return first;
  const metadata = Object.fromEntries(Object.entries(first).filter(([name]) => !continuation.includes(name)));
  return withItems(metadata, collection.members, bodies.flatMap((body) => itemsOf(body, collection) ?? []));
}

function conditionsOf(input: Record<string, unknown>, allowed: readonly string[]): readonly ItemCondition[] {
  const where = input.where ?? [];
  if (!Array.isArray(where)) throw new OperationExecutorError(codes.projection_request_invalid);
  return where.map((entry) => {
    if (!isObject(entry) || typeof entry.path !== "string" || !allowed.includes(entry.path)) throw new OperationExecutorError(codes.projection_request_invalid);
    if (typeof entry.contains === "string") return { path: entry.path, contains: entry.contains };
    if (entry.equals === undefined) throw new OperationExecutorError(codes.projection_request_invalid);
    return { path: entry.path, equals: entry.equals };
  });
}

export function read(parts: ExecutorParts, request: unknown, context: InvocationContext): Promise<CapabilityExecution> {
  return run(parts, request, async () => {
    const input = requestRecord(request);
    const ticket = typeof input.result === "string" ? parts.results.read(input.result, context) : undefined;
    if (ticket === undefined) throw new OperationExecutorError(codes.result_unknown);
    const operation = await parts.resolver.load(ticket.provider, ticket.id);
    requireOperationDigest({ operation_sha256: ticket.source_digest }, operation);
    const variant = operation.contract.responseVariants.find((candidate) => candidate.status === ticket.status);
    if (variant === undefined) throw new OperationExecutorError(codes.response_contract_violation);
    const policy = responsePolicy(input, parts.input);
    const offset = input.offset ?? 0;
    const search = input.search;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || search !== undefined && typeof search !== "string") throw new OperationExecutorError(codes.projection_request_invalid);
    const collection = responseCollection(variant);
    const continuation = [variant.pagination?.continuationUriPath, variant.pagination?.continuationTokenPath].filter((path): path is string => path !== undefined);
    const body = await storedBody(parts, ticket, collection, continuation);
    const searchable = collection === undefined ? [] : searchablePaths(variant, collection);
    const conditions = conditionsOf(input, searchable);
    const all = collection === undefined ? undefined : itemsOf(body, collection);
    if (all === undefined && (conditions.length > 0 || search !== undefined || offset > 0)) throw new OperationExecutorError(codes.projection_request_invalid);
    const matched = all === undefined || collection === undefined ? undefined : matchingItems(all, collection, conditions, search, searchable);
    const page = matched === undefined || collection === undefined ? body : withItems(body, collection.members, matched.slice(offset, offset + policy.maxItems));
    const wirePolicy = operation.entry.wire_policy;
    const response = projectResponse(parts.input, operation.contract, { status: ticket.status, headers: ticket.headers, body: page }, operation.enums, policy, { status: ticket.status, ...(wirePolicy ? { wire_policy: wirePolicy } : {}) });
    const returned = collection === undefined ? undefined : projectedItems(response, collection);
    const counted = all === undefined || matched === undefined || returned === undefined ? {} : {
      items: { total: all.length, matched: matched.length, offset, returned, ...(offset + returned < matched.length ? { next_offset: offset + returned } : {}) },
    };
    return { plane: ticket.provider, id: ticket.id, result: input.result, response, ...counted, truncated: response.truncated === true };
  });
}
