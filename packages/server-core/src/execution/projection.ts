import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { contractsConfig } from "../contracts/config.js";
import { isBinaryRoot, jsonBytes, type LoadedOperationContract, type ResponseMember, type ResponseVariant } from "../contracts/index.js";
import { responsesConfig } from "../responses/config.js";
import { UNLIMITED, normalizeResponseMatch, projectOperationResponse, statusDiagnostic, type MatchCheckpoint, type MatchSlice, type ProjectionMatchMetadata, type ProjectionResult } from "../responses/index.js";
import type { OperationExecutorInput, RequestEnum } from "../ports/index.js";
import type { LifecycleResponse } from "../lifecycle/index.js";
import { shared } from "../shared/config.js";
import { returnedFields } from "../shared/field-tree.js";
import { pattern } from "../shared/pattern.js";
import { resolveSelect } from "../shared/select.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import { decodeXmlResponse } from "./xml.js";

const codes = executionConfig.codes;
const { outcomes, refusals } = responsesConfig.codes;
const projection = executionConfig.projection;
const args = executionConfig.arguments;
const headerBoolean = pattern(projection.header_boolean);
const decimalInteger = pattern(shared.patterns.decimal_integer);
const types = shared.contract.member_types;
const kinds = contractsConfig.grammar.lifecycle_kinds;

type ReplyHead = Pick<LifecycleResponse, "status" | "headers">;
type Reply = Readonly<Record<string, unknown>>;

interface ReplyContent extends Reply {
  readonly data: unknown;
}

type ReplyFrame = (content: ReplyContent) => Reply;

interface ReplyFrames {
  readonly fuller: Iterable<ReplyFrame>;
  readonly omitted: ReplyFrame;
}

export interface SelectedContent {
  readonly data: unknown;
  readonly cut: boolean;
}

interface ContentSelection<T extends SelectedContent> {
  readonly none: SelectedContent;
  readonly within: (maxBytes: number) => Promise<T>;
}

export interface ResponsePolicy {
  readonly select: readonly string[];
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly match?: unknown;
}

export function responsePolicy(input: Record<string, unknown>, settings: OperationExecutorInput): ResponsePolicy {
  const limits = settings.limits.projection;
  const select = input[args.select] ?? [];
  const maxItems = input[args.max_items] ?? UNLIMITED;
  const maxBytes = input[args.max_bytes] ?? UNLIMITED;
  if (!Array.isArray(select) || select.length > limits.maxSelectPaths || new Set(select).size !== select.length
    || select.some((path) => typeof path !== "string" || !path || Buffer.byteLength(path) > limits.maxPathBytes)
    || !Number.isSafeInteger(maxItems) || (maxItems as number) < limits.minMaxItems
    || !Number.isSafeInteger(maxBytes) || (maxBytes as number) < limits.minMaxBytes) throw new OperationExecutorError(refusals.invalid_projection_request);
  return { select: select as string[], maxItems: maxItems as number, maxBytes: maxBytes as number, ...(input[args.match] === undefined ? {} : { match: input[args.match] }) };
}

export function selectedPaths(contract: LoadedOperationContract, select: readonly string[], options: { readonly status?: number; readonly lenient?: boolean } = {}): string[] {
  if (select.length === 0) return [];
  const variants = options.status === undefined ? contract.responseVariants : contract.responseVariants.filter((variant) => variant.status === options.status);
  const selectable = [...new Set(variants.flatMap((variant) => variant.selectablePaths))];
  const resolved = resolveSelect(selectable, select);
  if (resolved.unknown.length && options.lenient !== true) {
    throw new OperationExecutorError(refusals.path_not_selectable, {
      reason: projection.select_refused, not_selectable: resolved.unknown, ...returnedFields(selectable),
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

function projectHeaders(variant: ResponseVariant, sent: ReplyHead["headers"]): Reply {
  const result: Record<string, unknown> = {};
  for (const member of variant.headers ?? []) {
    if (member.name.endsWith(shared.http.response_header_wildcard_suffix) && member.type === types.object) {
      const prefix = member.name.slice(0, -shared.http.response_header_wildcard_suffix.length).toLowerCase();
      const record: Record<string, string> = {};
      for (const [name, value] of Object.entries(sent)) if (name.toLowerCase().startsWith(prefix)) record[name] = value;
      if (Object.keys(record).length) result[member.name] = record;
      continue;
    }
    const found = Object.entries(sent).find(([name]) => name.toLowerCase() === member.name.toLowerCase());
    if (found) result[member.name] = headerValue(found[1], member);
    else if (member.alwaysPresent === true) throw new OperationExecutorError(codes.api_response_invalid, { header: member.name });
  }
  return result;
}

function absentHeaders(variant: ResponseVariant, headers: ReplyHead["headers"]): readonly string[] {
  if (!projection.absent_headers_named_for.includes(variant.lifecycle.kind)) return [];
  const sent = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
  return (variant.headers ?? []).filter((member) => !member.name.endsWith(shared.http.response_header_wildcard_suffix) && !sent.has(member.name.toLowerCase())).map((member) => member.name);
}

function matchFields(match: ProjectionMatchMetadata, scanned = match.scannedItems): Readonly<Record<string, unknown>> {
  return { match_outcome: match.matchOutcome, scanned_items: scanned, scan_complete: match.scanComplete, stop_reason: match.stopReason };
}

function replyHead(contract: LoadedOperationContract, { status, headers }: ReplyHead): { readonly variant: ResponseVariant; readonly headers: Reply; readonly absent: readonly string[] } {
  const variant = contract.responseVariants.find((candidate) => candidate.status === status);
  if (!variant) throw new OperationExecutorError(refusals.response_contract_violation, { diagnostic: statusDiagnostic(status) });
  return { variant, headers: projectHeaders(variant, headers), absent: absentHeaders(variant, headers) };
}

function replyFrames(headers: Reply, absent: readonly string[]): ReplyFrames {
  const largest = Object.keys(headers).sort((first, second) => jsonBytes(headers[second]) - jsonBytes(headers[first]));
  const leftOut = (names: readonly string[], explained: boolean): Reply => names.length === 0 ? {} : { headers_left_out: names, ...(explained ? { headers_left_out_reason: projection.headers_left_out } : {}) };
  const without = (names: readonly string[], explained: boolean): ReplyFrame => {
    const shown = Object.fromEntries(Object.entries(headers).filter(([name]) => !names.includes(name)));
    const fields = { ...(Object.keys(shown).length ? { headers: shown } : {}), ...leftOut(names, explained), ...(absent.length ? { headers_not_sent: absent } : {}) };
    return ({ data, ...rest }) => ({ data, ...fields, ...rest });
  };
  function* fuller(): Generator<ReplyFrame> {
    for (let count = 0; count <= largest.length; count += 1) yield without(largest.slice(0, count), true);
    if (largest.length > 0) yield without(largest, false);
  }
  return { fuller: fuller(), omitted: ({ data, ...rest }) => ({ data, ...leftOut(largest, false), ...rest }) };
}

function selectedContent({ data, cut }: SelectedContent, outcome: string): ReplyContent {
  return { data, truncated: cut, truncated_paths: [], projection_outcome: outcome };
}

export async function projectResponse(input: OperationExecutorInput, contract: LoadedOperationContract, response: LifecycleResponse, enums: ReadonlyMap<number, RequestEnum>, policy: ResponsePolicy, options: { readonly status?: number; readonly collection_complete?: boolean; readonly scanned_items?: number; readonly signal?: AbortSignal } = {}): Promise<Reply> {
  const status = options.status ?? response.status;
  const { variant, headers, absent } = replyHead(contract, { status, headers: response.headers });
  if (contract.method === shared.http.methods.head || contract.transport?.empty_response) return { data: null, headers, truncated: false, projection_outcome: projection.headers_only_outcome };
  let body = response.body;
  if (variant.wireFormat === shared.xml.wire_format && variant.root) {
    if (typeof body !== "string") throw new OperationExecutorError(codes.api_response_invalid);
    body = decodeXmlResponse(body, variant.root, input.limits.json_max_depth, contract.transport);
  } else if (body instanceof Uint8Array && variant.root && variant.root.type !== types.binary && !variant.root.binaryFormat) {
    try { body = JSON.parse(new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(body)); }
    catch { throw new OperationExecutorError(codes.api_response_invalid); }
  }
  const match = policy.match === undefined ? undefined : normalizeResponseMatch(contract, policy.match, enums, input.limits.projection);
  if (match !== undefined && "refused" in match) throw new OperationExecutorError(refusals.invalid_projection_request, { reason: match.refused });
  let checkpoint: MatchCheckpoint | undefined;
  let verified: ProjectionMatchMetadata | undefined;
  const project = async (frame: ReplyFrame) => {
    const reply = (result: Exclude<ProjectionResult, { readonly outcome: "refused" }>): Reply => frame({
      data: "data" in result ? result.data : null,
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
        limits: input.limits.projection, status, enums, frame: reply,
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
  const { fuller, omitted } = replyFrames(headers, absent);
  for (const frame of fuller) {
    const { reply, result } = await project(frame);
    if (result.outcome !== "refused") return reply(result);
    if (result.code !== refusals.projection_too_large) throw new OperationExecutorError(result.code, result.diagnostic === undefined ? {} : { diagnostic: result.diagnostic });
  }
  return omitted({ ...selectedContent({ data: null, cut: true }, projection.omitted_outcome), ...(verified ? matchFields(verified, options.scanned_items) : {}) });
}

export async function replyAround<T extends SelectedContent>(contract: LoadedOperationContract, response: ReplyHead, maxBytes: number, selection: ContentSelection<T>): Promise<{ readonly response: Reply; readonly selected: T }> {
  const { headers, absent } = replyHead(contract, response);
  const { fuller, omitted } = replyFrames(headers, absent);
  const reply = (frame: ReplyFrame, outcome: string) => (content: SelectedContent): Reply => frame(selectedContent(content, outcome));
  const filled = async (around: (content: SelectedContent) => Reply, left: number) => {
    const selected = await selection.within(left);
    return { response: around(selected), selected };
  };
  for (const frame of fuller) {
    const around = reply(frame, outcomes.projected);
    const left = maxBytes - jsonBytes(around(selection.none));
    if (left >= 0) return filled(around, left);
  }
  const around = reply(omitted, projection.omitted_outcome);
  return filled(around, maxBytes - jsonBytes(around(selection.none)));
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
