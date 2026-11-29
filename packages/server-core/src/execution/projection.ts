import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { contractsConfig } from "../contracts/config.js";
import { isBinaryRoot, utf8Bytes, type LoadedOperationContract, type ResponseMember } from "../contracts/index.js";
import { responsesConfig } from "../responses/config.js";
import { normalizeResponseMatch, projectOperationResponse, statusDiagnostic, type MatchCheckpoint, type MatchSlice, type ProjectionMatchMetadata, type ProjectionResult } from "../responses/index.js";
import type { OperationExecutorInput, RequestEnum } from "../ports/index.js";
import type { LifecycleResponse } from "../lifecycle/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { resolveSelect } from "../shared/select.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import { responseWirePolicy } from "./wire.js";
import { decodeXmlResponse } from "./xml.js";

const codes = executionConfig.codes;
const refusals = responsesConfig.codes.refusals;
const projection = executionConfig.projection;
const args = executionConfig.arguments;
const headerBoolean = pattern(projection.header_boolean);
const decimalInteger = pattern(shared.patterns.decimal_integer);
const types = shared.contract.member_types;
const kinds = contractsConfig.grammar.lifecycle_kinds;

export interface ResponsePolicy {
  readonly select: readonly string[];
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly match?: unknown;
}

export function responsePolicy(input: Record<string, unknown>, settings: OperationExecutorInput): ResponsePolicy {
  const limits = settings.limits.projection;
  const select = input[args.select] ?? [];
  const maxItems = input[args.max_items] ?? limits.defaultMaxItems;
  const maxBytes = input[args.max_bytes] ?? limits.defaultMaxBytes;
  if (!Array.isArray(select) || select.length > limits.maxSelectPaths || new Set(select).size !== select.length
    || select.some((path) => typeof path !== "string" || !path || Buffer.byteLength(path) > limits.maxPathBytes)
    || !Number.isSafeInteger(maxItems) || (maxItems as number) < limits.minMaxItems || (maxItems as number) > limits.maxMaxItems
    || !Number.isSafeInteger(maxBytes) || (maxBytes as number) < limits.minMaxBytes || (maxBytes as number) > limits.maxMaxBytes) throw new OperationExecutorError(refusals.invalid_projection_request);
  return { select: select as string[], maxItems: maxItems as number, maxBytes: maxBytes as number, ...(input[args.match] === undefined ? {} : { match: input[args.match] }) };
}

export function selectedPaths(contract: LoadedOperationContract, select: readonly string[], options: { readonly status?: number; readonly lenient?: boolean } = {}): string[] {
  if (select.length === 0) return [];
  const variants = options.status === undefined ? contract.responseVariants : contract.responseVariants.filter((variant) => variant.status === options.status);
  const selectable = [...new Set(variants.flatMap((variant) => variant.selectablePaths))];
  const resolved = resolveSelect(selectable, select);
  if (resolved.unknown.length && options.lenient !== true) {
    throw new OperationExecutorError(refusals.path_not_selectable, {
      reason: projection.select_refused.reason, not_selectable: resolved.unknown,
      selectable: selectable.slice(0, projection.select_refused.max_listed), selectable_total: selectable.length,
    });
  }
  return [...resolved.paths];
}

function headerValue(value: string, member: ResponseMember): unknown {
  if (member.type === types.string) return value;
  if (member.type === types.boolean && headerBoolean.test(value)) return value.toLowerCase() === shared.text.true_text;
  if (member.type === types.integer && decimalInteger.test(value) && Number.isSafeInteger(Number(value))) return Number(value);
  if (member.type === types.number && value.trim() === value && value !== "" && Number.isFinite(Number(value))) return Number(value);
  throw new OperationExecutorError(codes.api_response_invalid, { header: member.name });
}

export function projectHeaders(contract: LoadedOperationContract, response: LifecycleResponse, status = response.status): Readonly<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  const variant = contract.responseVariants.find((candidate) => candidate.status === status);
  for (const member of variant?.headers ?? []) {
    if (member.name.endsWith(shared.http.response_header_wildcard_suffix) && member.type === types.object) {
      const prefix = member.name.slice(0, -shared.http.response_header_wildcard_suffix.length).toLowerCase();
      const record: Record<string, string> = {};
      for (const [name, value] of Object.entries(response.headers)) if (name.toLowerCase().startsWith(prefix)) record[name] = value;
      if (Object.keys(record).length) result[member.name] = record;
      continue;
    }
    const found = Object.entries(response.headers).find(([name]) => name.toLowerCase() === member.name.toLowerCase());
    if (found) result[member.name] = headerValue(found[1], member);
    else if (member.alwaysPresent === true) throw new OperationExecutorError(codes.api_response_invalid, { header: member.name });
  }
  return result;
}

export function absentHeaders(contract: LoadedOperationContract, response: LifecycleResponse, status = response.status): readonly string[] {
  const variant = contract.responseVariants.find((candidate) => candidate.status === status);
  if (variant === undefined || !projection.absent_headers_named_for.includes(variant.lifecycle.kind)) return [];
  const sent = new Set(Object.keys(response.headers).map((name) => name.toLowerCase()));
  return (variant.headers ?? []).filter((member) => !member.name.endsWith(shared.http.response_header_wildcard_suffix) && !sent.has(member.name.toLowerCase())).map((member) => member.name);
}

function matchFields(match: ProjectionMatchMetadata, scanned = match.scannedItems): Readonly<Record<string, unknown>> {
  return { match_outcome: match.matchOutcome, scanned_items: scanned, scan_complete: match.scanComplete, stop_reason: match.stopReason };
}

export async function projectResponse(input: OperationExecutorInput, contract: LoadedOperationContract, response: LifecycleResponse, enums: ReadonlyMap<number, RequestEnum>, policy: ResponsePolicy, options: { readonly status?: number; readonly collection_complete?: boolean; readonly scanned_items?: number; readonly wire_policy?: Readonly<Record<string, unknown>>; readonly signal?: AbortSignal } = {}): Promise<Readonly<Record<string, unknown>>> {
  const status = options.status ?? response.status;
  const variant = contract.responseVariants.find((candidate) => candidate.status === status);
  if (!variant) throw new OperationExecutorError(refusals.response_contract_violation, { diagnostic: statusDiagnostic(status) });
  const headers = projectHeaders(contract, response, status);
  const absent = absentHeaders(contract, response, status);
  if (contract.method === shared.http.methods.head || responseWirePolicy(options.wire_policy).response_body === executionConfig.wire.policy.response_body.none) return { data: null, headers, truncated: false, projection_outcome: projection.headers_only_outcome };
  let body = response.body;
  if (variant.wireFormat === shared.xml.wire_format && variant.root) {
    if (typeof body !== "string") throw new OperationExecutorError(codes.api_response_invalid);
    body = decodeXmlResponse(body, variant.root, input.limits.json_max_depth, options.wire_policy);
  } else if (body instanceof Uint8Array && variant.root && variant.root.type !== types.binary && !variant.root.binaryFormat) {
    try { body = JSON.parse(new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(body)); }
    catch { throw new OperationExecutorError(codes.api_response_invalid); }
  }
  const match = policy.match === undefined ? undefined : normalizeResponseMatch(contract, policy.match, enums, input.limits.projection);
  if (match !== undefined && "refused" in match) throw new OperationExecutorError(refusals.invalid_projection_request, { reason: match.refused });
  let checkpoint: MatchCheckpoint | undefined;
  let verified: ProjectionMatchMetadata | undefined;
  const project = async (left: readonly string[], explained = true) => {
    const shown = Object.fromEntries(Object.entries(headers).filter(([name]) => !left.includes(name)));
    const reply = (result: Exclude<ProjectionResult, { readonly outcome: "refused" }>): Readonly<Record<string, unknown>> => ({
      data: "data" in result ? result.data : null,
      ...(Object.keys(shown).length ? { headers: shown } : {}),
      ...(left.length ? { headers_left_out: left, ...(explained ? { headers_left_out_reason: projection.headers_left_out } : {}) } : {}),
      ...(absent.length ? { headers_not_sent: absent } : {}),
      truncated: result.truncated.length > 0,
      truncated_paths: result.truncated,
      projection_outcome: result.outcome,
      ...("credentialMaterialWithheld" in result ? { credential_material_withheld: result.credentialMaterialWithheld } : {}),
      ...("match" in result && result.match ? matchFields(result.match, options.scanned_items) : {}),
    });
    for (;;) {
      if (options.signal?.aborted) throw new OperationExecutorError(codes.operation_cancelled);
      const slice: MatchSlice = checkpoint ? { from: checkpoint } : {};
      const result = projectOperationResponse(contract, body, { select: policy.select, maxItems: policy.maxItems, maxBytes: policy.maxBytes }, {
        limits: input.limits.projection, status, enums, contractDefaultSelection: policy.select.length === 0, frame: reply,
        ...(match === undefined ? {} : { match, matchSlice: slice }), ...(options.collection_complete === undefined ? {} : { matchCollectionComplete: options.collection_complete }),
      });
      if (slice.verified) {
        checkpoint = slice.verified.checkpoint;
        verified = slice.verified.metadata;
      }
      if (!slice.next) return { reply, result };
      checkpoint = slice.next;
      await yieldToEventLoop();
    }
  };
  const largest = Object.keys(headers).sort((first, second) => utf8Bytes(JSON.stringify(headers[second])) - utf8Bytes(JSON.stringify(headers[first])));
  const tooLarge = (candidate: Awaited<ReturnType<typeof project>>): boolean => candidate.result.outcome === "refused" && candidate.result.code === refusals.projection_too_large;
  let attempt = await project([]);
  for (let count = 1; tooLarge(attempt) && count <= largest.length; count += 1) attempt = await project(largest.slice(0, count));
  if (tooLarge(attempt) && largest.length > 0) attempt = await project(largest, false);
  if (tooLarge(attempt)) return { data: null, ...(largest.length ? { headers_left_out: largest } : {}), truncated: true, truncated_paths: [], projection_outcome: projection.omitted_outcome, ...(verified ? matchFields(verified, options.scanned_items) : {}) };
  const { reply, result } = attempt;
  if (result.outcome === "refused") throw new OperationExecutorError(result.code, result.diagnostic === undefined ? {} : { diagnostic: result.diagnostic });
  return reply(result);
}

export function isBinaryResponse(contract: LoadedOperationContract, status: number): boolean {
  return isBinaryRoot(contract.responseVariants.find((variant) => variant.status === status)?.root);
}

export function isFinalResponse(contract: LoadedOperationContract, status: number): boolean {
  const variant = contract.responseVariants.find((candidate) => candidate.status === status);
  if (variant === undefined) return false;
  return variant.lifecycle.kind === kinds.terminal || variant.root === null && variant.lifecycle.kind === kinds.accepted_untrackable;
}

export function declaresNoBody(contract: LoadedOperationContract, status: number): boolean {
  return contract.responseVariants.find((variant) => variant.status === status)?.root === null;
}
