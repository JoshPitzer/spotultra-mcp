import { matchingEncoding, type ShownFiles } from "../encoding.js";
import { contractsConfig } from "../../contracts/config.js";
import { requestDescriptorAt } from "../../contracts/index.js";
import { binaryOverLimit, credentialRefused, isBinaryBody, type BodyFile } from "../../requests/index.js";
import { requestsConfig } from "../../requests/config.js";
import { ADDRESS_ROOT, BODY_PREFIX, BODY_ROOT } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import { digestHex, randomHex } from "../../shared/digest.js";
import { ApiOperationsError } from "../../shared/errors.js";
import { isObject } from "../../shared/json.js";
import { executorConfig } from "./config.js";
import { held, type FileReview, type HeldFile } from "./file-review.js";
import { jsonValue } from "./json-file.js";
import { OperationExecutorError } from "../errors.js";
import type { ResolvedOperation } from "../resolve.js";
import type { ExecutorParts } from "./parts.js";

const codes = executorConfig.codes;
const files = executorConfig.files;

type HeldFiles = Map<string, BodyFile>;

interface FileValues {
  readonly values: Record<string, unknown>;
  readonly shown: ShownFiles;
  readonly held: HeldFiles;
}

function refuse(slot: string, message: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new OperationExecutorError(codes.file_reference_invalid, { ...details, slot, message });
}

interface Reference {
  readonly path: string;
  readonly fill?: Readonly<Record<string, string>>;
}

function reference(value: unknown): Reference | undefined {
  if (!isObject(value)) return undefined;
  const { [files.key]: path, [files.fill]: fill, ...others } = value;
  if (typeof path !== "string" || Object.keys(others).length) return undefined;
  if (fill === undefined) return { path };
  const entries = isObject(fill) ? Object.entries(fill) : [];
  return entries.length && entries.every(([text, filled]) => text.length > 0 && typeof filled === "string") ? { path, fill: fill as Readonly<Record<string, string>> } : undefined;
}

interface Place {
  readonly slot: string;
  readonly address: string;
  readonly siblings: Readonly<Record<string, unknown>>;
  readonly top: boolean;
}

function takesJson(operation: ResolvedOperation, place: Place): boolean {
  const body = operation.contract.body;
  if (!body) return false;
  const members = body.members ?? [{ ...body.root, name: ADDRESS_ROOT, required: body.required }];
  const descriptor = requestDescriptorAt(members, place.address.slice(BODY_PREFIX.length));
  return descriptor !== null && files.json_types.includes(descriptor.type);
}

function encodedAs(parts: ExecutorParts, operation: ResolvedOperation, place: Place): BufferEncoding | undefined {
  const member = place.top ? (operation.contract.body?.members ?? []).find((candidate) => BODY_PREFIX + candidate.name === place.slot) : undefined;
  if (place.slot === BODY_ROOT && (place.top || isBinaryBody(operation.contract.body)) || member?.format !== undefined && files.base64.formats.includes(member.format)) return files.base64.encoding as BufferEncoding;
  const stated = parts.input.encodings?.(operation.entry.id);
  if (stated === undefined) refuse(place.slot, files.messages.encoding_unknown);
  return matchingEncoding(stated, place.address, place.siblings, place.top)?.as as BufferEncoding | undefined;
}

function writtenAs(operation: ResolvedOperation, place: Place, encoding: BufferEncoding | undefined): string {
  const body = operation.contract.body;
  if (place.slot === BODY_ROOT && isBinaryBody(body)) return files.written.bytes;
  if (place.slot === BODY_ROOT && body?.wireFormat === shared.text.wire_format) return files.written.plain_text;
  if (encoding === files.base64.encoding) return files.written.base64;
  return body?.wireFormat === shared.xml.wire_format ? files.written.xml_text : files.written.json_text;
}

function largest(operation: ResolvedOperation, place: Place): number | undefined {
  const body = operation.contract.body;
  if (place.slot !== BODY_ROOT || !isBinaryBody(body)) return undefined;
  return body?.inlineBinary?.maxDecodedBytes ?? body?.inlineMultipartFile?.maxDecodedBytes;
}

export type { FilePreparation } from "./file-review.js";

async function spooledText(parts: ExecutorParts, operation: ResolvedOperation, token: string, place: Place, found: FileValues): Promise<string> {
  const spool = parts.input.spool!;
  const recorded = spool.sha256(token);
  const file = await spool.claim(token);
  let content: HeldFile;
  try {
    const written = writtenAs(operation, place, undefined);
    const binary = written === files.written.bytes;
    const read = await held(spool.files, place.slot, file.location, file, binary ? files.written.from_base64 : written, undefined, !binary);
    if (read.file.sha256 !== recorded) throw new OperationExecutorError(shared.errors.spooled_missing.code, { message: shared.errors.spooled_missing.message });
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
  const named = literals === undefined ? reference(value) : undefined;
  if (named !== undefined) {
    const { path, fill } = named;
    const expected = review?.request.expectedFile;
    const file = await parts.input.files.find(path).catch((error: unknown) => {
      if (path === expected?.path) throw new OperationExecutorError(shared.codes.file_changed, { message: files.messages.changed });
      return error instanceof ApiOperationsError ? refuse(place.slot, error.message, error.details) : refuse(place.slot, files.messages.form);
    });
    if (expected !== undefined && path === expected.path && (file.location !== expected.location || file.path !== expected.path || file.bytes !== expected.bytes)) {
      throw new OperationExecutorError(shared.codes.file_changed, { message: files.messages.changed });
    }
    if (takesJson(operation, place)) return jsonValue(parts.input.files, place.slot, file, fill);
    const written = writtenAs(operation, place, encodedAs(parts, operation, place));
    const limit = largest(operation, place);
    if (limit !== undefined && file.bytes > limit) throw new OperationExecutorError(codes.file_too_large, { slot: place.slot, file: file.path, bytes: file.bytes, limit, message: files.messages.too_large });
    const content = await held(parts.input.files, place.slot, path, file, written, review, false, fill);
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

function holds(value: unknown, matches: (entry: unknown) => boolean): boolean {
  if (matches(value)) return true;
  if (Array.isArray(value)) return value.some((entry) => holds(entry, matches));
  return isObject(value) && Object.values(value).some((entry) => holds(entry, matches));
}

export function holdsSpooled(parts: ExecutorParts, value: unknown): boolean {
  const spool = parts.input.spool;
  return spool !== undefined && holds(value, (entry) => spool.spooled(entry));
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

export async function fileValues(parts: ExecutorParts, operation: ResolvedOperation, given: unknown, supplied: Readonly<Record<string, unknown>>, review?: FileReview): Promise<FileValues> {
  if (!isObject(given)) throw new OperationExecutorError(codes.file_reference_invalid, { message: files.messages.form });
  const found: FileValues = { values: {}, shown: new Map(), held: new Map() };
  for (const [slot, value] of Object.entries(given)) {
    if (!slot.startsWith(BODY_PREFIX)) refuse(slot, files.messages.not_body);
    if (Object.hasOwn(supplied, slot)) refuse(slot, files.messages.slot_twice);
    if (!holds(value, (entry) => reference(entry) !== undefined)) refuse(slot, files.messages.form);
    found.values[slot] = await filled(parts, operation, value, { slot, address: slot, siblings: { ...supplied, ...given }, top: true }, found, review);
  }
  return found;
}
