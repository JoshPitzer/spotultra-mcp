import type { ResponseVariant } from "../../contracts/index.js";
import type { LifecycleResult } from "../../lifecycle/index.js";
import type { CapabilityExecution, InvocationContext } from "../../ports/index.js";
import { ARRAY_SUFFIX, BODY_PREFIX, MEMBER_SEPARATOR, RESPONSE_PREFIX, arrayItems, memberPrefix, valueAt } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import { isObject } from "../../shared/json.js";
import { pattern } from "../../shared/pattern.js";
import { responsesConfig } from "../../responses/config.js";
import { statusDiagnostic } from "../../responses/index.js";
import { itemsOf, matchingItems, responseCollection, searchablePaths, withItems, type ItemCondition, type ResponseCollection } from "../collection.js";
import { requireOperationDigest } from "../compose.js";
import { executorConfig } from "./config.js";
import { OperationExecutorError } from "../errors.js";
import { projectResponse, responsePolicy, selectedPaths } from "../projection.js";
import type { ResolvedOperation } from "../resolve.js";
import type { StoredTicket } from "../state.js";
import { run } from "./outcome.js";
import { requestRecord, type ExecutorParts } from "./parts.js";
import type { StoredResponse } from "./response-storage/index.js";
import { inline, scanCollection } from "./response-storage/saved.js";

const codes = executorConfig.codes;
const refusals = responsesConfig.codes.refusals;
const results = executorConfig.results;
const references = executorConfig.references;
const args = executorConfig.arguments;
const handlePattern = pattern(shared.patterns.sha256_hex);

type Document = Readonly<Record<string, unknown>>;

function projectedItems(response: unknown, collection: ResponseCollection): number | undefined {
  return isObject(response) ? itemsOf(response.data, collection)?.length : undefined;
}

export async function describeStored(parts: ExecutorParts, result: LifecycleResult, stored: StoredResponse, document: Document, context: InvocationContext, received?: number, inventoryTotal?: number): Promise<Document> {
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
  const returned = collection === undefined ? undefined : projectedItems(document.response, collection);
  if (received !== undefined) {
    const reply = { ...document, result: handle, ...(returned === undefined ? {} : { items: { total: received, returned } }) };
    if (isObject(document.download) && Array.isArray(document.download.files) && Buffer.byteLength(JSON.stringify(reply)) > parts.input.limits.result_max_bytes) {
      const { files: names, ...folder } = document.download;
      return { ...reply, download: { ...folder, file_count: names.length } };
    }
    return reply;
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
  return withItems(metadata, collection, bodies.flatMap((body) => itemsOf(body, collection) ?? []));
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

async function saved(parts: ExecutorParts, handle: unknown, context: InvocationContext): Promise<{ readonly ticket: StoredTicket; readonly operation: ResolvedOperation; readonly variant: ResponseVariant }> {
  const ticket = typeof handle === "string" ? parts.results.read(handle, context) : undefined;
  if (ticket === undefined) throw new OperationExecutorError(codes.result_unknown);
  const operation = await parts.resolver.load(ticket.provider, ticket.id);
  requireOperationDigest({ [args.operation_sha256]: ticket.source_digest }, operation);
  const variant = operation.contract.responseVariants.find((candidate) => candidate.status === ticket.status);
  if (variant === undefined) throw new OperationExecutorError(refusals.response_contract_violation, { diagnostic: statusDiagnostic(ticket.status) });
  return { ticket, operation, variant };
}

function continuationOf(variant: ResponseVariant): readonly string[] {
  return [variant.pagination?.continuationUriPath, variant.pagination?.continuationTokenPath].filter((path): path is string => path !== undefined);
}

function within(path: string, outer: string): boolean {
  return path === outer || path.startsWith(memberPrefix(outer)) || path.startsWith(arrayItems(outer));
}

function refuseReference(slot: string, message: string): never {
  throw new OperationExecutorError(codes.reference_invalid, { slot, message });
}

export async function referencedValues(parts: ExecutorParts, given: unknown, supplied: Readonly<Record<string, unknown>>, context: InvocationContext): Promise<Record<string, unknown>> {
  if (!isObject(given)) throw new OperationExecutorError(codes.reference_invalid, { message: references.form });
  const values: Record<string, unknown> = {};
  for (const [slot, reference] of Object.entries(given)) {
    const handle = isObject(reference) ? reference[args.reference.result] : undefined;
    const path = isObject(reference) ? reference[args.reference.path] : undefined;
    if (!isObject(reference) || typeof handle !== "string" || !handlePattern.test(handle) || typeof path !== "string") refuseReference(slot, references.form);
    if (!slot.startsWith(BODY_PREFIX)) refuseReference(slot, references.not_body);
    if (Object.hasOwn(supplied, slot)) refuseReference(slot, references.slot_twice);
    const { ticket, variant } = await saved(parts, handle, context);
    if (!path.startsWith(RESPONSE_PREFIX) || path.includes(ARRAY_SUFFIX) || !variant.selectablePaths.some((candidate) => within(candidate, path))) refuseReference(slot, references.path);
    if ((variant.credentialMaterialWithheld ?? []).some((withheld) => within(withheld, path) || within(path, withheld))) refuseReference(slot, references.withheld);
    const body = await storedBody(parts, ticket, responseCollection(variant), continuationOf(variant));
    const value = valueAt(body, path.slice(RESPONSE_PREFIX.length).split(MEMBER_SEPARATOR));
    if (value === undefined) refuseReference(slot, references.missing);
    values[slot] = value;
  }
  return values;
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
    const selection = await storedSelection(parts, ticket, collection, continuationOf(variant), conditions, search, searchable, offset, policy.maxItems, signal);
    const wirePolicy = operation.entry.wire_policy;
    const response = await projectResponse(parts.input, operation.contract, { status: ticket.status, headers: ticket.headers, body: selection.body }, operation.enums, policy, { status: ticket.status, ...(signal ? { signal } : {}), ...(wirePolicy ? { wire_policy: wirePolicy } : {}) });
    const returned = collection === undefined ? undefined : projectedItems(response, collection);
    const { total, matched } = selection;
    const counted = total === undefined || matched === undefined || returned === undefined ? {} : {
      items: { total, matched, offset, returned, ...(offset + returned < matched ? { next_offset: offset + returned } : {}) },
    };
    return { plane: ticket.provider, id: ticket.id, result: input[args.result], response, ...counted, truncated: response.truncated === true };
  });
}
