import type { InputEncoding, LocalFile } from "../../ports/index.js";
import { isBinaryBody, type BodyFile, type RequestWirePolicy } from "../../requests/index.js";
import { BODY_PREFIX, BODY_ROOT } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import { digestHex, randomHex, runningDigest } from "../../shared/digest.js";
import { ApiOperationsError } from "../../shared/errors.js";
import { isObject } from "../../shared/json.js";
import { executionConfig } from "../config.js";
import { contentWriter, type WrittenPiece } from "../content.js";
import { OperationExecutorError } from "../errors.js";
import type { ResolvedOperation } from "../resolve.js";
import type { ExecutorParts } from "./parts.js";

const codes = executionConfig.codes;
const files = executionConfig.files;
const textEncoding = shared.text.encoding as BufferEncoding;

export type ShownFiles = Map<string, Readonly<Record<string, unknown>>>;

export type HeldFiles = Map<string, BodyFile>;

export interface FileValues {
  readonly values: Record<string, unknown>;
  readonly shown: ShownFiles;
  readonly held: HeldFiles;
}

function refuse(slot: string, message: string): never {
  throw new OperationExecutorError(codes.file_reference_invalid, { slot, message });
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

function largest(parts: ExecutorParts, operation: ResolvedOperation, place: Place): number {
  const body = operation.contract.body;
  const general = parts.input.limits.file_max_bytes;
  if (place.slot !== BODY_ROOT || !isBinaryBody(body)) return general;
  return body?.inlineBinary?.maxDecodedBytes ?? body?.inlineMultipartFile?.maxDecodedBytes ?? (operation.entry.wire_policy as RequestWirePolicy | undefined)?.binary_max_bytes ?? general;
}

async function held(parts: ExecutorParts, slot: string, file: LocalFile, written: string): Promise<{ readonly file: BodyFile; readonly shown: Readonly<Record<string, unknown>> }> {
  const whole = runningDigest();
  const content = runningDigest();
  const writing = contentWriter(written);
  let read = 0;
  let text = 0;
  let wire = 0;
  const take = (piece: WrittenPiece): void => { content.update(piece.text); text += piece.text.byteLength; wire += piece.wire.byteLength; };
  try {
    for await (const chunk of parts.input.files.chunks(file.location)) { whole.update(chunk); read += chunk.byteLength; take(writing.push(chunk)); }
    take(writing.end());
  } catch (error) { refuse(slot, error instanceof TypeError ? files.messages.not_text : files.messages.unreadable); }
  const sha256 = whole.hex();
  return {
    file: { location: file.location, bytes: read, sha256, written, wire_bytes: wire },
    shown: { file: file.path, bytes: text, sha256: content.hex(), file_bytes: read, file_sha256: sha256 },
  };
}

async function filled(parts: ExecutorParts, operation: ResolvedOperation, value: unknown, place: Place, found: FileValues): Promise<unknown> {
  const path = reference(value);
  if (path !== undefined) {
    const file = await parts.input.files.find(path).catch((error: unknown) => refuse(place.slot, error instanceof ApiOperationsError ? error.message : files.messages.form));
    const written = writtenAs(operation, place, encodedAs(parts, operation, place));
    const limit = largest(parts, operation, place);
    if (file.bytes > limit) throw new OperationExecutorError(codes.file_too_large, { slot: place.slot, file: file.path, bytes: file.bytes, limit, message: files.messages.too_large });
    const content = await held(parts, place.slot, file, written);
    const token = randomHex(files.token_bytes);
    found.shown.set(token, content.shown);
    found.held.set(token, content.file);
    return token;
  }
  if (Array.isArray(value)) return Promise.all(value.map((entry) => filled(parts, operation, entry, { slot: place.slot, address: place.address + files.address.element, siblings: {}, top: false }, found)));
  if (!isObject(value)) return value;
  const output: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) output[name] = await filled(parts, operation, entry, { slot: place.slot, address: place.address + files.address.member + name, siblings: value, top: false }, found);
  return output;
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

export async function fileValues(parts: ExecutorParts, operation: ResolvedOperation, given: unknown, supplied: Readonly<Record<string, unknown>>): Promise<FileValues> {
  if (!isObject(given)) throw new OperationExecutorError(codes.file_reference_invalid, { message: files.messages.form });
  const found: FileValues = { values: {}, shown: new Map(), held: new Map() };
  for (const [slot, value] of Object.entries(given)) {
    if (!slot.startsWith(BODY_PREFIX)) refuse(slot, files.messages.not_body);
    if (Object.hasOwn(supplied, slot)) refuse(slot, files.messages.slot_twice);
    const before = found.held.size;
    found.values[slot] = await filled(parts, operation, value, { slot, address: slot, siblings: { ...supplied, ...given }, top: true }, found);
    if (found.held.size === before) refuse(slot, files.messages.form);
  }
  return found;
}
