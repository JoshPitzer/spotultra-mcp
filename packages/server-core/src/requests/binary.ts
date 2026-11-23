import type { LoadedOperationContract, RequestBodySection } from "../contracts/index.js";
import { isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { ADDRESS_ROOT, BODY_ROOT } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { digestHex, randomHex } from "../shared/digest.js";
import { pattern } from "../shared/pattern.js";
import { requestsConfig } from "./config.js";
import { dataKeys } from "./json.js";
import { RequestCompositionError, type RequestLimits, type RequestWirePolicy } from "./types.js";

const { base64, multipart: framing, preview_kinds: previewKinds } = requestsConfig.binary;
const errors = requestsConfig.errors;
const { codes, bounds } = requestsConfig.violations;
const binaryFormat = shared.formats.names.binary;
const memberTypes = shared.contract.member_types;
const base64Encoding = shared.text.base64 as BufferEncoding;
const filenameText = pattern(shared.patterns.safe_filename);
const inputFields = framing.input_fields;
const requiredInputFields = Object.values(inputFields);

export interface BinaryRequest {
  readonly body: Uint8Array;
  readonly content_type: string;
  readonly preview: unknown;
}

export function isBinaryBody(body: RequestBodySection | null | undefined): boolean {
  return Boolean(body?.inlineBinary || body?.inlineMultipartFile || body?.root.type === memberTypes.binary || body?.root.format === binaryFormat);
}

export function isCanonicalBase64(value: string): boolean {
  return Buffer.from(value, base64Encoding).toString(base64Encoding) === value;
}

function overLimit(actual: number, limit: number): RequestCompositionError {
  return new RequestCompositionError(errors.binary_limit, [{ key: BODY_ROOT, path: ADDRESS_ROOT, code: codes.constraint_violated, bound: bounds.max_decoded_bytes, actual, limit }]);
}

export function decodeBase64(value: unknown, maximum: number): Uint8Array {
  if (typeof value !== "string") throw new RequestCompositionError(errors.binary_invalid);
  if (value.length > Math.ceil(maximum / base64.quantum_bytes) * base64.quantum_chars) throw overLimit(Buffer.byteLength(value, base64Encoding), maximum);
  const decoded = Buffer.from(value, base64Encoding);
  if (decoded.toString(base64Encoding) !== value) throw new RequestCompositionError(errors.binary_invalid);
  if (decoded.length > maximum) throw overLimit(decoded.length, maximum);
  return Uint8Array.from(decoded);
}

export function multipartBody(boundary: string, partName: string, filename: string, contentType: string, bytes: Uint8Array): Uint8Array {
  const delimiter = framing.boundary_delimiter + boundary;
  const header = Buffer.from(delimiter + framing.line_break
    + framing.disposition_start + partName + framing.disposition_filename + filename + framing.disposition_end + framing.line_break
    + shared.http.outgoing_headers.content_type + framing.header_separator + contentType + framing.line_break + framing.line_break);
  const footer = Buffer.from(framing.line_break + delimiter + framing.boundary_delimiter + framing.line_break);
  return Uint8Array.from(Buffer.concat([header, bytes, footer]));
}

export function multipartContentType(boundary: string): string {
  return shared.http.media_types.multipart_form + framing.boundary_parameter + boundary;
}

function givenInCall(stated: number | undefined, limits: RequestLimits): number {
  const held = limits.max_body_bytes ?? limits.max_values_bytes;
  return stated === undefined ? held : Math.min(stated, held);
}

function sentBytes(data: unknown, decoded: number, shownAs: ReadonlyMap<string, Readonly<Record<string, unknown>>> | undefined): number {
  const shown = typeof data === "string" ? shownAs?.get(data)?.file_bytes : undefined;
  return typeof shown === "number" ? shown : decoded;
}

interface BinaryPreview {
  readonly kind: string;
  readonly encoding: string;
  readonly data: unknown;
  readonly decoded_bytes?: number;
}

interface MultipartFilePreview {
  readonly kind: string;
  readonly part_name: string;
  readonly filename: string;
  readonly content_type: string;
  readonly encoding: string;
  readonly data: unknown;
  readonly decoded_bytes: number;
}

export function binaryRequest(contract: LoadedOperationContract, supplied: unknown, policy: RequestWirePolicy | undefined, limits: RequestLimits, shownAs?: ReadonlyMap<string, Readonly<Record<string, unknown>>>, reviewKey?: string): BinaryRequest {
  const inline = contract.body?.inlineBinary;
  if (inline) {
    const bytes = decodeBase64(supplied, givenInCall(inline.maxDecodedBytes, limits));
    return { body: bytes, content_type: inline.contentType, preview: { kind: previewKinds.binary, encoding: inline.inputEncoding, data: supplied } satisfies BinaryPreview };
  }
  const multipart = contract.body?.inlineMultipartFile;
  if (multipart) {
    if (!isPlainJsonObject(supplied) || dataKeys(supplied).length !== requiredInputFields.length || !requiredInputFields.every((key) => readOwnDataValue(supplied, key).present)) throw new RequestCompositionError(errors.multipart_invalid);
    const filename = readOwnDataValue(supplied, inputFields.filename).value;
    const policyMatch = typeof filename === "string" && filenameText.test(filename) && (multipart.filenamePolicy.allowedExactNames.includes(filename) || multipart.filenamePolicy.allowedSuffixes.some((suffix) => filename.length > suffix.length && filename.endsWith(suffix)));
    if (!policyMatch || readOwnDataValue(supplied, inputFields.content_type).value !== multipart.contentType || readOwnDataValue(supplied, inputFields.encoding).value !== multipart.inputEncoding) throw new RequestCompositionError(errors.multipart_invalid);
    const data = readOwnDataValue(supplied, inputFields.data).value;
    const bytes = decodeBase64(data, givenInCall(multipart.maxDecodedBytes, limits));
    const suffix = reviewKey === undefined ? randomHex(framing.boundary_random_bytes) : digestHex(reviewKey, framing.boundary_random_bytes);
    const boundary = framing.boundary_prefix + suffix;
    const body = multipartBody(boundary, multipart.partName, filename, multipart.contentType, bytes);
    if (body.length > (limits.max_body_bytes ?? limits.max_values_bytes)) throw new RequestCompositionError(errors.body_limit);
    return {
      body, content_type: multipartContentType(boundary),
      preview: { kind: previewKinds.multipart_file, part_name: multipart.partName, filename, content_type: multipart.contentType, encoding: multipart.inputEncoding, data, decoded_bytes: sentBytes(data, bytes.length, shownAs) } satisfies MultipartFilePreview,
    };
  }
  const maximum = policy?.binary_max_bytes ?? limits.max_body_bytes;
  if (policy?.binary_encoding !== shared.text.base64 || maximum === undefined || !policy.media_type) throw new RequestCompositionError(errors.binary_policy_required);
  const bytes = decodeBase64(supplied, Math.min(maximum, limits.max_body_bytes ?? maximum));
  return { body: bytes, content_type: policy.media_type, preview: { kind: previewKinds.binary, encoding: policy.binary_encoding, data: supplied, decoded_bytes: sentBytes(supplied, bytes.length, shownAs) } satisfies BinaryPreview };
}
