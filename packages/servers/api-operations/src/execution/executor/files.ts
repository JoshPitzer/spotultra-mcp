import type { LocalFile } from "../../ports/index.js";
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

function encodedAs(slot: string, operation: ResolvedOperation, siblings: Readonly<Record<string, unknown>> | undefined, top: boolean): BufferEncoding | undefined {
  const marked = siblings !== undefined && files.base64.sibling_values.includes(String(siblings[files.base64.sibling_member]));
  const member = top ? (operation.contract.body?.members ?? []).find((candidate) => BODY_PREFIX + candidate.name === slot) : undefined;
  const root = top && slot === BODY_ROOT;
  return marked || root || member?.format !== undefined && files.base64.formats.includes(member.format) ? files.base64.encoding as BufferEncoding : undefined;
}

function text(slot: string, file: LocalFile, encoding: BufferEncoding | undefined): string {
  if (encoding !== undefined) return Buffer.from(file.bytes).toString(encoding);
  try { return new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(file.bytes); }
  catch { return refuse(slot, files.messages.not_text); }
}

async function filled(parts: ExecutorParts, slot: string, operation: ResolvedOperation, value: unknown, siblings: Readonly<Record<string, unknown>> | undefined, top: boolean, shown: ShownFiles): Promise<unknown> {
  const path = reference(value);
  if (path !== undefined) {
    const file = await parts.input.files.read(path).catch((error: unknown) => refuse(slot, error instanceof ApiOperationsError ? error.message : files.messages.form));
    const content = text(slot, file, encodedAs(slot, operation, siblings, top));
    shown.set(content, { file: file.path, bytes: Buffer.byteLength(content, textEncoding), sha256: digestHex(content), file_bytes: file.bytes.byteLength, file_sha256: file.sha256 });
    return content;
  }
  if (Array.isArray(value)) return Promise.all(value.map((entry) => filled(parts, slot, operation, entry, undefined, false, shown)));
  if (!isObject(value)) return value;
  const output: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) output[name] = await filled(parts, slot, operation, entry, value, false, shown);
  return output;
}

export async function fileValues(parts: ExecutorParts, operation: ResolvedOperation, given: unknown, supplied: Readonly<Record<string, unknown>>): Promise<FileValues> {
  if (!isObject(given)) throw new OperationExecutorError(codes.file_reference_invalid, { message: files.messages.form });
  const values: Record<string, unknown> = {};
  const shown: ShownFiles = new Map();
  for (const [slot, value] of Object.entries(given)) {
    if (!slot.startsWith(BODY_PREFIX)) refuse(slot, files.messages.not_body);
    if (Object.hasOwn(supplied, slot)) refuse(slot, files.messages.slot_twice);
    const before = shown.size;
    values[slot] = await filled(parts, slot, operation, value, undefined, true, shown);
    if (shown.size === before) refuse(slot, files.messages.form);
  }
  return { values, shown };
}
