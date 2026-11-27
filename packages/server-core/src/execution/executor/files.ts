import { contractsConfig } from "../../contracts/config.js";
import { requestDescriptorAt } from "../../contracts/index.js";
import type { InputEncoding, InvocationTarget, LocalFile, OperationFileReader } from "../../ports/index.js";
import { binaryOverLimit, credentialRefused, isBinaryBody, RequestCompositionError, type BodyFile, type RequestWirePolicy } from "../../requests/index.js";
import { requestsConfig } from "../../requests/config.js";
import { storageConfig } from "../../storage/config.js";
import { BODY_PREFIX, BODY_ROOT } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import { digestHex, randomHex, runningDigest } from "../../shared/digest.js";
import { ApiOperationsError } from "../../shared/errors.js";
import { isObject } from "../../shared/json.js";
import { executionConfig } from "../config.js";
import { contentWriter, type ContentWriter, type WrittenPiece } from "../content.js";
import { OperationExecutorError } from "../errors.js";
import type { ResolvedOperation } from "../resolve.js";
import type { ExecutorParts } from "./parts.js";

const codes = executionConfig.codes;
const files = executionConfig.files;
const textEncoding = shared.text.encoding as BufferEncoding;
const placeholderMark = Buffer.from(requestsConfig.sql_token.placeholder, textEncoding);

export type ShownFiles = Map<string, Readonly<Record<string, unknown>>>;

export type HeldFiles = Map<string, BodyFile>;

export interface FileValues {
  readonly values: Record<string, unknown>;
  readonly shown: ShownFiles;
  readonly held: HeldFiles;
}

function refuse(slot: string, message: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new OperationExecutorError(codes.file_reference_invalid, { ...details, slot, message });
}

function reference(value: unknown): string | undefined {
  if (!isObject(value)) return undefined;
  const keys = Object.keys(value);
  const path = value[files.key];
  return keys.length === 1 && typeof path === "string" ? path : undefined;
}

interface Place {
  readonly slot: string;
  readonly address: string;
  readonly siblings: Readonly<Record<string, unknown>>;
  readonly top: boolean;
}

function leaf(address: string): string {
  return address.slice(address.lastIndexOf(files.address.member) + files.address.member.length);
}

function encodedAs(parts: ExecutorParts, operation: ResolvedOperation, place: Place): BufferEncoding | undefined {
  const member = place.top ? (operation.contract.body?.members ?? []).find((candidate) => BODY_PREFIX + candidate.name === place.slot) : undefined;
  if (place.slot === BODY_ROOT && (place.top || isBinaryBody(operation.contract.body)) || member?.format !== undefined && files.base64.formats.includes(member.format)) return files.base64.encoding as BufferEncoding;
  const stated = parts.input.encodings?.(operation.entry.id);
  if (stated === undefined) refuse(place.slot, files.messages.encoding_unknown);
  const encoding = stated.find((entry) => entry.member === place.address);
  if (encoding === undefined) return undefined;
  const sibling = place.siblings[place.top ? encoding.when.member : leaf(encoding.when.member)];
  return encoding.when.values.includes(String(sibling)) ? encoding.as as BufferEncoding : undefined;
}

function writtenAs(operation: ResolvedOperation, place: Place, encoding: BufferEncoding | undefined): string {
  const body = operation.contract.body;
  if (place.slot === BODY_ROOT && isBinaryBody(body)) return files.written.bytes;
  if (encoding === files.base64.encoding) return files.written.base64;
  if (encoding !== undefined) refuse(place.slot, files.messages.encoding_unknown);
  return body?.wireFormat === shared.xml.wire_format ? files.written.xml_text : files.written.json_text;
}

function largest(operation: ResolvedOperation, place: Place): number | undefined {
  const body = operation.contract.body;
  if (place.slot !== BODY_ROOT || !isBinaryBody(body)) return undefined;
  return body?.inlineBinary?.maxDecodedBytes ?? body?.inlineMultipartFile?.maxDecodedBytes ?? (operation.entry.wire_policy as RequestWirePolicy | undefined)?.binary_max_bytes;
}

interface HeldFile {
  readonly file: BodyFile;
  readonly shown: Readonly<Record<string, unknown>>;
}

interface BlockProgress {
  hash: ReturnType<typeof runningDigest>;
  readonly digests: string[];
}

interface FileProgress {
  readonly source: LocalFile;
  readonly whole: ReturnType<typeof runningDigest>;
  readonly content: ReturnType<typeof runningDigest>;
  readonly writing: ContentWriter;
  readonly blocks?: BlockProgress;
  read: number;
  text: number;
  wire: number;
  units?: number;
  marks?: { carry: Buffer; count: number };
  ready?: HeldFile;
}

export type FilePreparation = Map<string, FileProgress>;

interface FileReview {
  readonly request: NonNullable<InvocationTarget["review"]>;
  readonly preparation: FilePreparation;
}

function changed(): never {
  throw new OperationExecutorError(shared.codes.file_changed, { message: files.messages.changed });
}

function sameFile(left: LocalFile, right: LocalFile): boolean {
  return left.location === right.location && left.path === right.path && left.bytes === right.bytes && left.revision === right.revision;
}

function checkBudget(review: FileReview | undefined): void {
  if (review === undefined) return;
  review.request.signal.throwIfAborted();
  if (!review.request.withinBudget()) throw new OperationExecutorError(codes.timeout_or_cancelled);
}

function take(progress: FileProgress, piece: WrittenPiece): void {
  progress.content.update(piece.text);
  progress.text += piece.text.byteLength;
  progress.wire += piece.wire.byteLength;
}

function textUnits(bytes: Uint8Array): number {
  let units = 0;
  for (const byte of bytes) {
    if ((byte & files.utf8.continuation_mask) !== files.utf8.continuation) units += 1;
    if (byte >= files.utf8.four_byte_lead) units += 1;
  }
  return units;
}

function countMarks(marks: NonNullable<FileProgress["marks"]>, bytes: Uint8Array): void {
  const all = Buffer.concat([marks.carry, bytes]);
  let end = 0;
  for (let at = all.indexOf(placeholderMark); at >= 0; at = all.indexOf(placeholderMark, end)) {
    marks.count += 1;
    end = at + placeholderMark.byteLength;
  }
  marks.carry = Buffer.from(all.subarray(Math.max(end, all.length - placeholderMark.byteLength + 1)));
}

function addBytes(progress: FileProgress, bytes: Uint8Array): void {
  if (progress.units !== undefined) progress.units += textUnits(bytes);
  if (progress.marks !== undefined) countMarks(progress.marks, bytes);
  take(progress, progress.writing.push(bytes));
  progress.whole.update(bytes);
  progress.read += bytes.byteLength;
  if (progress.blocks === undefined) return;
  progress.blocks.hash.update(bytes);
  if (progress.read % files.authentication_block_bytes === 0) {
    progress.blocks.digests.push(progress.blocks.hash.hex());
    progress.blocks.hash = runningDigest();
  }
}

async function held(reader: OperationFileReader, slot: string, reference: string, file: LocalFile, written: string, review?: FileReview, counted = false): Promise<HeldFile> {
  const key = JSON.stringify([slot, reference, written]);
  let progress = review?.preparation.get(key);
  if (progress === undefined) {
    progress = {
      source: file, whole: runningDigest(), content: runningDigest(), writing: contentWriter(written), read: 0, text: 0, wire: 0,
      ...(counted ? { units: 0, marks: { carry: Buffer.alloc(0), count: 0 } } : {}),
      ...(review?.request.authenticateBlocks === true ? { blocks: { hash: runningDigest(), digests: [] } } : {}),
    };
    review?.preparation.set(key, progress);
  }
  if (!sameFile(progress.source, file)) changed();
  checkBudget(review);
  if (progress.ready !== undefined) return progress.ready;
  const signal = review?.request.signal;
  try {
    for await (const chunk of reader.chunks(file.location, signal, review === undefined ? undefined : progress.read, review === undefined ? undefined : file.revision)) {
      if (review === undefined) { addBytes(progress, chunk); continue; }
      if (progress.read + chunk.byteLength > file.bytes) changed();
      for (let offset = 0; offset < chunk.byteLength;) {
        checkBudget(review);
        const room = files.authentication_block_bytes - progress.read % files.authentication_block_bytes;
        const end = Math.min(offset + room, chunk.byteLength);
        addBytes(progress, chunk.subarray(offset, end));
        offset = end;
      }
      checkBudget(review);
    }
    if (review !== undefined) {
      const found = await reader.find(reference).catch(() => changed());
      if (!sameFile(file, found) || progress.read !== file.bytes) changed();
    }
    take(progress, progress.writing.end());
  } catch (error) {
    if (error instanceof OperationExecutorError || error instanceof RequestCompositionError || signal?.aborted) throw error;
    if (error instanceof ApiOperationsError && error.code === shared.codes.file_changed) changed();
    refuse(slot, error instanceof TypeError ? files.messages.not_text : files.messages.unreadable);
  }
  const blocks = progress.blocks;
  if (blocks !== undefined && progress.read % files.authentication_block_bytes !== 0) blocks.digests.push(blocks.hash.hex());
  const sha256 = progress.whole.hex();
  progress.ready = {
    file: { location: file.location, bytes: progress.read, sha256, written, wire_bytes: progress.wire, ...(blocks === undefined ? {} : { block_sha256: blocks.digests }), ...(progress.units === undefined ? {} : { characters: progress.units }), ...(progress.marks === undefined ? {} : { placeholders: progress.marks.count }) },
    shown: { file: file.path, bytes: progress.text, sha256: progress.content.hex(), file_bytes: progress.read, file_sha256: sha256 },
  };
  return progress.ready;
}

async function spooledText(parts: ExecutorParts, operation: ResolvedOperation, token: string, place: Place, found: FileValues): Promise<string> {
  const spool = parts.input.spool!;
  const recorded = spool.sha256(token);
  const file = await spool.claim(token);
  let content: HeldFile;
  try {
    const written = writtenAs(operation, place, undefined);
    const binary = written === files.written.bytes;
    const read = await held(spool.files, place.slot, file.location, file, binary ? files.written.from_base64 : written, undefined, !binary);
    if (read.file.sha256 !== recorded) throw new OperationExecutorError(storageConfig.errors.spooled_missing.code, { message: storageConfig.errors.spooled_missing.message });
    const limit = largest(operation, place);
    if (limit !== undefined && read.file.wire_bytes > limit) throw binaryOverLimit(read.file.wire_bytes, limit);
    content = { file: { ...read.file, spooled: true }, shown: { bytes: read.file.bytes, sha256: read.file.sha256, ...(binary ? { decoded_bytes: read.file.wire_bytes } : {}) } };
  } catch (error) {
    await spool.release(file.location).catch(() => undefined);
    throw error;
  }
  const placed = randomHex(files.token_bytes);
  found.shown.set(placed, content.shown);
  found.held.set(placed, content.file);
  return placed;
}

async function filled(parts: ExecutorParts, operation: ResolvedOperation, value: unknown, place: Place, found: FileValues, review?: FileReview, literals?: ReadonlySet<string>): Promise<unknown> {
  const spool = parts.input.spool;
  if (literals !== undefined && spool?.spooled(value)) {
    const member = place.top ? operation.contract.body?.members?.find((entry) => place.slot === BODY_PREFIX + entry.name) : undefined;
    if (member?.credentialInput?.mode === contractsConfig.grammar.credential_modes.opaque_binding) {
      const limit = Math.max(member.credentialInput.maxDecodedBytes, requestsConfig.credentials.binding_name_max_bytes);
      return await spool.boundedText(value, limit) ?? credentialRefused(member.name);
    }
    if (literals.has(spool.sha256(value)!)) return spool.expand(value);
    return spooledText(parts, operation, value, place, found);
  }
  const path = literals === undefined ? reference(value) : undefined;
  if (path !== undefined) {
    const expected = review?.request.expectedFile;
    const file = await parts.input.files.find(path).catch((error: unknown) => {
      if (path === expected?.path) throw new OperationExecutorError(shared.codes.file_changed, { message: files.messages.changed });
      return error instanceof ApiOperationsError ? refuse(place.slot, error.message, error.details) : refuse(place.slot, files.messages.form);
    });
    if (expected !== undefined && path === expected.path && (file.location !== expected.location || file.path !== expected.path || file.bytes !== expected.bytes)) {
      throw new OperationExecutorError(shared.codes.file_changed, { message: files.messages.changed });
    }
    const written = writtenAs(operation, place, encodedAs(parts, operation, place));
    const limit = largest(operation, place);
    if (limit !== undefined && file.bytes > limit) throw new OperationExecutorError(codes.file_too_large, { slot: place.slot, file: file.path, bytes: file.bytes, limit, message: files.messages.too_large });
    const content = await held(parts.input.files, place.slot, path, file, written, review);
    const token = randomHex(files.token_bytes);
    found.shown.set(token, content.shown);
    found.held.set(token, content.file);
    return token;
  }
  if (Array.isArray(value)) {
    const entries: unknown[] = [];
    for (const entry of value) entries.push(await filled(parts, operation, entry, { slot: place.slot, address: place.address + files.address.element, siblings: {}, top: false }, found, review, literals));
    return entries;
  }
  if (!isObject(value)) return value;
  const output: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) output[name] = await filled(parts, operation, entry, { slot: place.slot, address: place.address + files.address.member + name, siblings: value, top: false }, found, review, literals);
  return output;
}

export function holdsSpooled(parts: ExecutorParts, value: unknown): boolean {
  const spool = parts.input.spool;
  if (spool === undefined) return false;
  if (spool.spooled(value)) return true;
  if (Array.isArray(value)) return value.some((entry) => holdsSpooled(parts, entry));
  return isObject(value) && Object.values(value).some((entry) => holdsSpooled(parts, entry));
}

export async function releaseSpooled(parts: ExecutorParts, held: HeldFiles): Promise<void> {
  const spool = parts.input.spool;
  if (spool === undefined) return;
  await Promise.allSettled([...held.values()].filter((file) => file.spooled).map((file) => spool.release(file.location)));
}

function literalDigests(parts: ExecutorParts, operation: ResolvedOperation): ReadonlySet<string> {
  const literals: unknown[] = [requestsConfig.sql_token.marker, ...(parts.input.refusalValues?.(operation.entry.id) ?? [])];
  for (const field of operation.contract.sqlTokenFields ?? []) {
    for (const set of field.declaration.sets) literals.push(set.value);
  }
  for (const definition of operation.contract.requestDiscriminators ?? []) {
    literals.push(definition.derivedValue, ...(definition.scope?.values ?? []));
    const members = operation.contract.body?.members;
    const reference = members && requestDescriptorAt(members, definition.path)?.enum_ref;
    if (reference !== undefined) {
      for (const value of operation.enums.get(reference)?.values ?? []) literals.push(value);
    }
    for (const branch of definition.branches) literals.push(branch.value);
  }
  for (const encoding of parts.input.encodings?.(operation.entry.id) ?? []) literals.push(...encoding.when.values);
  return new Set(literals.filter((literal): literal is string => typeof literal === "string").map((literal) => digestHex(literal)));
}

export async function spoolValues(parts: ExecutorParts, operation: ResolvedOperation, given: Readonly<Record<string, unknown>>): Promise<FileValues> {
  const found: FileValues = { values: {}, shown: new Map(), held: new Map() };
  const spool = parts.input.spool!;
  const literals = literalDigests(parts, operation);
  try {
    for (const [slot, value] of Object.entries(given)) {
      found.values[slot] = slot.startsWith(BODY_PREFIX) ? await filled(parts, operation, value, { slot, address: slot, siblings: given, top: true }, found, undefined, literals) : await spool.expand(value);
    }
  } catch (error) {
    await releaseSpooled(parts, found.held);
    throw error;
  }
  return found;
}

export function encodedTexts(encodings: readonly InputEncoding[] | undefined, values: unknown): ShownFiles {
  const shown: ShownFiles = new Map();
  if (encodings === undefined || encodings.length === 0 || !isObject(values)) return shown;
  const walk = (value: unknown, address: string, siblings: Readonly<Record<string, unknown>>, top: boolean): void => {
    if (typeof value === "string") {
      const encoding = encodings.find((entry) => entry.member === address);
      const sibling = encoding === undefined ? undefined : siblings[top ? encoding.when.member : leaf(encoding.when.member)];
      if (encoding !== undefined && encoding.when.values.includes(String(sibling))) shown.set(value, { bytes: Buffer.byteLength(value, textEncoding), sha256: digestHex(value) });
      return;
    }
    if (Array.isArray(value)) { for (const entry of value) walk(entry, address + files.address.element, {}, false); return; }
    if (isObject(value)) for (const [name, entry] of Object.entries(value)) walk(entry, address + files.address.member + name, value, false);
  };
  for (const [slot, value] of Object.entries(values)) if (slot.startsWith(BODY_PREFIX)) walk(value, slot, values, true);
  return shown;
}

export async function fileValues(parts: ExecutorParts, operation: ResolvedOperation, given: unknown, supplied: Readonly<Record<string, unknown>>, review?: FileReview): Promise<FileValues> {
  if (!isObject(given)) throw new OperationExecutorError(codes.file_reference_invalid, { message: files.messages.form });
  const found: FileValues = { values: {}, shown: new Map(), held: new Map() };
  for (const [slot, value] of Object.entries(given)) {
    if (!slot.startsWith(BODY_PREFIX)) refuse(slot, files.messages.not_body);
    if (Object.hasOwn(supplied, slot)) refuse(slot, files.messages.slot_twice);
    const before = found.held.size;
    found.values[slot] = await filled(parts, operation, value, { slot, address: slot, siblings: { ...supplied, ...given }, top: true }, found, review);
    if (found.held.size === before) refuse(slot, files.messages.form);
  }
  return found;
}
