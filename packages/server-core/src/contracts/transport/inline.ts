import type { ContractValidationContext } from "../validation/options.js";
import type { CredentialSensitivity, JsonScalar, RequestBodySection, RequestDescriptor, RequestDescriptorType, RequestMember, SqlTokenDeclaration, SqlTokenSet } from "../model/types.js";
import { shared } from "../../shared/config.js";
import { pattern } from "../../shared/pattern.js";
import { transportConfig } from "./config.js";
import { CLOSED_KEYS, KEYS, SCALAR_TYPES, TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isJsonScalar, isPlainJsonArray, isPlainJsonObject, isPositiveInteger, optionalPositiveInteger, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";

const OCTET_STREAM = shared.http.media_types.octet_stream;
const BASE64 = shared.text.base64;
const SAFE_FILENAME = pattern(shared.patterns.safe_filename);
const PART_NAME = transportConfig.grammar.multipart_part_name;
const { credential_modes: MODES, sensitivity: SENSITIVITY, sql_token_encodings: ENCODINGS } = transportConfig.grammar;

export function requireBoundedByteCap(obj: object, key: string, ceiling: number): number {
  const { present, value } = readOwnDataValue(obj, key);
  if (!present || !isPositiveInteger(value) || value > ceiling) {
    fail();
  }
  return value;
}

export function readSortedUniqueStrings(
  context: ContractValidationContext,
  obj: object,
  key: string,
  maximum: number,
  admits: (value: unknown) => boolean,
): readonly string[] {
  const found = readOwnDataValue(obj, key);
  if (!found.present || !isPlainJsonArray(found.value, context.limits.maxArrayLength) || found.value.length > maximum) {
    fail();
  }
  const values: string[] = [];
  for (const entry of found.value as readonly unknown[]) {
    if (!admits(entry)) {fail();}
    values.push(entry as string);
  }
  for (let index = 1; index < values.length; index += 1) {
    if ((values[index - 1] as string) >= (values[index] as string)) {fail();}
  }
  return Object.freeze(values);
}

function statedByteCount(obj: object, key: string): { readonly maxDecodedBytes?: number } {
  const maxDecodedBytes = optionalPositiveInteger(obj, key);
  return maxDecodedBytes === undefined ? {} : { maxDecodedBytes };
}

export function loadInlineBinary(
  raw: unknown,
  root: RequestDescriptor,
  required: boolean,
  effectiveWrite: boolean,
): NonNullable<RequestBodySection["inlineBinary"]> {
  if (!isPlainJsonObject(raw)) {fail();}
  requireClosedKeys(raw, CLOSED_KEYS.inline_binary);
  if (
    !required || !effectiveWrite ||
    (root.type !== TYPES.string && root.type !== TYPES.binary) || root.format !== shared.formats.names.binary ||
    requireString(raw, KEYS.content_type) !== OCTET_STREAM ||
    requireString(raw, KEYS.input_encoding) !== BASE64
  ) {
    fail();
  }
  return Object.freeze({
    contentType: OCTET_STREAM as "application/octet-stream",
    inputEncoding: BASE64 as "base64",
    ...statedByteCount(raw, KEYS.max_decoded_bytes),
  });
}

export function loadInlineMultipartFile(
  context: ContractValidationContext,
  raw: unknown,
  root: RequestDescriptor,
  required: boolean,
  effectiveWrite: boolean,
): NonNullable<RequestBodySection["inlineMultipartFile"]> {
  if (!isPlainJsonObject(raw)) {fail();}
  requireClosedKeys(raw, CLOSED_KEYS.inline_multipart_file);
  if (
    !required || !effectiveWrite ||
    root.type !== TYPES.string || root.format !== shared.formats.names.binary ||
    requireString(raw, KEYS.part_name) !== PART_NAME ||
    requireString(raw, KEYS.content_type) !== OCTET_STREAM ||
    requireString(raw, KEYS.input_encoding) !== BASE64
  ) {
    fail();
  }
  const suffixPrefix = transportConfig.syntax.filename.suffix_prefix;
  const policyRaw = readOwnDataValue(raw, KEYS.filename_policy);
  if (!policyRaw.present || !isPlainJsonObject(policyRaw.value)) {fail();}
  requireClosedKeys(policyRaw.value, CLOSED_KEYS.filename_policy);
  const readNames = (key: string, suffix: boolean): readonly string[] => {
    const names = readSortedUniqueStrings(context, policyRaw.value as object, key, context.limits.maxArrayLength, (entry) =>
      typeof entry === "string" && entry.length > 0 && entry.length <= context.limits.maxPrivateFilenameLength &&
      SAFE_FILENAME.test(entry) && entry.startsWith(suffixPrefix) === suffix);
    if (names.length === 0) {fail();}
    return names;
  };
  return Object.freeze({
    partName: PART_NAME as "file",
    contentType: OCTET_STREAM as "application/octet-stream",
    inputEncoding: BASE64 as "base64",
    ...statedByteCount(raw, KEYS.max_decoded_bytes),
    filenamePolicy: Object.freeze({
      allowedExactNames: readNames(KEYS.allowed_exact_names, false),
      allowedSuffixes: readNames(KEYS.allowed_suffixes, true),
    }),
  });
}

function names(context: ContractValidationContext, raw: object, key: string): readonly string[] {
  const { present, value } = readOwnDataValue(raw, key);
  if (!present) return Object.freeze([]);
  if (!isPlainJsonArray(value, context.limits.maxArrayLength) || value.length === 0 || value.some((entry) => typeof entry !== "string" || entry.length === 0)) fail();
  if (new Set(value).size !== value.length) fail();
  return Object.freeze([...value as string[]]);
}

function sets(context: ContractValidationContext, raw: object): readonly SqlTokenSet[] {
  const { present, value } = readOwnDataValue(raw, KEYS.sets);
  if (!present) return Object.freeze([]);
  if (!isPlainJsonArray(value, context.limits.maxArrayLength) || value.length === 0) fail();
  const loaded = value.map((entry): SqlTokenSet => {
    if (!isPlainJsonObject(entry)) fail();
    requireClosedKeys(entry, CLOSED_KEYS.sql_token_set);
    const member = requireString(entry, KEYS.member);
    const found = readOwnDataValue(entry, KEYS.value);
    const scalar = found.value;
    if (!member || !found.present || !isJsonScalar(scalar)) fail();
    return Object.freeze({ member, value: scalar as JsonScalar });
  });
  if (new Set(loaded.map((entry) => entry.member)).size !== loaded.length) fail();
  return Object.freeze(loaded);
}

function templateTokens(value: unknown): number {
  if (value === transportConfig.grammar.sql_token_template_token) return 1;
  if (Array.isArray(value)) return value.reduce((total: number, entry) => total + templateTokens(entry), 0);
  if (isPlainJsonObject(value)) return Object.values(value).reduce((total: number, entry) => total + templateTokens(entry), 0);
  return 0;
}

function loadSqlToken(context: ContractValidationContext, raw: unknown): SqlTokenDeclaration {
  if (!isPlainJsonObject(raw)) {fail();}
  requireClosedKeys(raw, CLOSED_KEYS.sql_token);
  const encoding = requireString(raw, KEYS.encoding);
  const template = readOwnDataValue(raw, KEYS.template);
  if (encoding === ENCODINGS.json_text) {
    if (!template.present || !isPlainJsonObject(template.value) || templateTokens(template.value) !== 1) fail();
  } else if (encoding !== ENCODINGS.token || template.present) {
    fail();
  }
  return Object.freeze({
    encoding: encoding as SqlTokenDeclaration["encoding"],
    ...(template.present ? { template: JSON.parse(JSON.stringify(template.value)) as unknown } : {}),
    sets: sets(context, raw),
    absent: names(context, raw, KEYS.absent),
    present: names(context, raw, KEYS.present),
  });
}

export function loadCredentialInput(
  context: ContractValidationContext,
  raw: unknown,
  type: RequestDescriptorType,
  required: boolean,
  sensitivity: CredentialSensitivity | undefined,
): NonNullable<RequestMember["credentialInput"]> {
  if (!isPlainJsonObject(raw)) {fail();}
  requireClosedKeys(raw, CLOSED_KEYS.credential_input);
  const mode = requireString(raw, KEYS.mode);
  const declared = readOwnDataValue(raw, KEYS.sql_token);
  if (
    sensitivity?.when !== SENSITIVITY.when.always || !SCALAR_TYPES.has(type) ||
    mode === MODES.opaque_binding && !required ||
    mode === MODES.sql_token && (!declared.present || type !== TYPES.string) ||
    mode !== MODES.opaque_binding && mode !== MODES.sql_token
  ) {
    fail();
  }
  if (declared.present && type !== TYPES.string) fail();
  return Object.freeze({
    mode: mode as NonNullable<RequestMember["credentialInput"]>["mode"],
    maxDecodedBytes: requireBoundedByteCap(raw, KEYS.max_decoded_bytes, context.limits.maxCredentialDecodedBytes),
    ...(declared.present ? { sqlToken: loadSqlToken(context, declared.value) } : {}),
  });
}
