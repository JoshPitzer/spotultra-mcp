import type { InputEncoding, LocalFile } from "../../ports/index.js";
import { isBinaryBody } from "../../requests/index.js";
import { BODY_PREFIX, BODY_ROOT } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import { digestHex } from "../../shared/digest.js";
import { ApiOperationsError } from "../../shared/errors.js";
import { isObject } from "../../shared/json.js";
import { executionConfig } from "../config.js";
import { OperationExecutorError } from "../errors.js";
import type { ResolvedOperation } from "../resolve.js";
import type { ExecutorParts } from "./parts.js";

const codes = executionConfig.codes;
const files = executionConfig.files;
const textEncoding = shared.text.encoding as BufferEncoding;

export type ShownFiles = Map<string, Readonly<Record<string, unknown>>>;

export interface FileValues {
  readonly values: Record<string, unknown>;
  readonly shown: ShownFiles;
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

function text(slot: string, file: LocalFile, encoding: BufferEncoding | undefined): string {
  if (encoding !== undefined) return Buffer.from(file.bytes).toString(encoding);
  try { return new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(file.bytes); }
  catch { return refuse(slot, files.messages.not_text); }
}

async function filled(parts: ExecutorParts, operation: ResolvedOperation, value: unknown, place: Place, shown: ShownFiles): Promise<unknown> {
  const path = reference(value);
  if (path !== undefined) {
    const file = await parts.input.files.read(path).catch((error: unknown) => refuse(place.slot, error instanceof ApiOperationsError ? error.message : files.messages.form));
    const content = text(place.slot, file, encodedAs(parts, operation, place));
    shown.set(content, { file: file.path, bytes: Buffer.byteLength(content, textEncoding), sha256: digestHex(content), file_bytes: file.bytes.byteLength, file_sha256: file.sha256 });
    return content;
  }
  if (Array.isArray(value)) return Promise.all(value.map((entry) => filled(parts, operation, entry, { slot: place.slot, address: place.address + files.address.element, siblings: {}, top: false }, shown)));
  if (!isObject(value)) return value;
  const output: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) output[name] = await filled(parts, operation, entry, { slot: place.slot, address: place.address + files.address.member + name, siblings: value, top: false }, shown);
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
  const values: Record<string, unknown> = {};
  const shown: ShownFiles = new Map();
  for (const [slot, value] of Object.entries(given)) {
    if (!slot.startsWith(BODY_PREFIX)) refuse(slot, files.messages.not_body);
    if (Object.hasOwn(supplied, slot)) refuse(slot, files.messages.slot_twice);
    const before = shown.size;
    values[slot] = await filled(parts, operation, value, { slot, address: slot, siblings: { ...supplied, ...given }, top: true }, shown);
    if (shown.size === before) refuse(slot, files.messages.form);
  }
  return { values, shown };
}
