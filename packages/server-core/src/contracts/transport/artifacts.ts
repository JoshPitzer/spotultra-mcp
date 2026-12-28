import type { ContractValidationContext } from "../validation/options.js";
import type { NameByOpening, RequestBodySection, RequestDescriptor, RequestMember, ResponseDescriptor, ResponseVariant } from "../model/types.js";
import { shared } from "../../shared/config.js";
import { canOpen } from "../../shared/opening.js";
import { transportConfig } from "./config.js";
import { CLOSED_KEYS, KEYS, PATTERNS, TYPES } from "../schema/vocabulary.js";
import { requireBoundedByteCap } from "./inline.js";
import { fail } from "../validation/errors.js";
import { isNonblankString, isPlainJsonArray, isPlainJsonObject, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";
import type { ContractLimits } from "../validation/options.js";

export function isPrivateArtifactFilename(value: unknown, explicitLimits: Pick<ContractLimits, "maxPrivateFilenameLength">): value is string {
  const maximum = explicitLimits.maxPrivateFilenameLength;
  return typeof value === "string"
    && value.length >= 1 && value.length <= maximum
    && PATTERNS.private_filename.test(value)
    && !value.includes(shared.paths.parent_segment);
}

export function isPrivateArtifactMediaType(value: unknown, explicitLimits: Pick<ContractLimits, "maxPrivateMediaTypeLength">): value is string {
  const maximum = explicitLimits.maxPrivateMediaTypeLength;
  return typeof value === "string"
    && value.length >= 1 && value.length <= maximum
    && PATTERNS.private_media_type.test(value);
}

function readSortedUniqueStrings(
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

export function loadPrivateMultipartFile(
  context: ContractValidationContext,
  raw: unknown,
  root: RequestDescriptor,
  required: boolean,
  additionalPropertiesAllowed: boolean,
  members: readonly RequestMember[],
  effectiveWrite: boolean,
): NonNullable<RequestBodySection["privateMultipartFile"]> {
  if (!isPlainJsonObject(raw)) {fail();}
  requireClosedKeys(raw, CLOSED_KEYS.private_multipart_file);
  if (
    !required || !effectiveWrite || additionalPropertiesAllowed
    || root.type !== TYPES.object
    || members.some((member) => member.required)
    || requireString(raw, KEYS.field_name) !== transportConfig.grammar.multipart_part_name
  ) {
    fail();
  }
  const allowedFilenames = readSortedUniqueStrings(context, raw, KEYS.allowed_filenames, context.limits.maxPrivateFileNames, (value) => isPrivateArtifactFilename(value, context.limits));
  const allowedExtensions = readSortedUniqueStrings(
    context,
    raw,
    KEYS.allowed_extensions,
    context.limits.maxPrivateFileNames,
    (value) => typeof value === "string" && value.length <= context.limits.maxPrivateExtensionLength && PATTERNS.private_extension.test(value),
  );
  const total = allowedFilenames.length + allowedExtensions.length;
  if (total < 1 || total > context.limits.maxPrivateFileNames) {fail();}
  const allowedMediaTypes = readSortedUniqueStrings(context, raw, KEYS.allowed_media_types, context.limits.maxPrivateMediaTypes, (value) => isPrivateArtifactMediaType(value, context.limits));
  if (allowedMediaTypes.length === 0) {fail();}
  return Object.freeze({
    fieldName: transportConfig.grammar.multipart_part_name as "file",
    maximumBytes: requireBoundedByteCap(raw, KEYS.maximum_bytes, context.limits.maxPrivateArtifactBytes),
    allowedFilenames,
    allowedExtensions,
    allowedMediaTypes,
  });
}

export function loadNamesByOpening(context: ContractValidationContext, raw: unknown, root: ResponseDescriptor | null): readonly NameByOpening[] {
  if (root?.type !== TYPES.binary || !isPlainJsonArray(raw, context.limits.maxPrivateFileNames) || raw.length === 0) {fail();}
  const names = raw.map((entry) => {
    if (!isPlainJsonObject(entry)) {fail();}
    requireClosedKeys(entry, CLOSED_KEYS.name_by_opening);
    const opening = requireString(entry, KEYS.opening);
    const filename = requireString(entry, KEYS.filename);
    if (!isNonblankString(opening) || !canOpen(opening) || !isPrivateArtifactFilename(filename, context.limits)) {fail();}
    return Object.freeze({ opening, filename });
  });
  if (names.some((entry, index) => names.slice(0, index).some((earlier) => entry.opening.startsWith(earlier.opening)))) {fail();}
  return Object.freeze(names);
}

export function loadPrivateArtifactOutput(
  context: ContractValidationContext,
  raw: unknown,
  root: ResponseDescriptor | null,
): NonNullable<ResponseVariant["privateArtifactOutput"]> {
  if (!isPlainJsonObject(raw)) {fail();}
  requireClosedKeys(raw, CLOSED_KEYS.private_artifact_output);
  if (root === null || !(root.type === TYPES.binary || (root.type === TYPES.string && root.binaryFormat === true))) {fail();}
  const allowedMediaTypes = readSortedUniqueStrings(context, raw, KEYS.allowed_media_types, context.limits.maxPrivateMediaTypes, (value) => isPrivateArtifactMediaType(value, context.limits));
  if (allowedMediaTypes.length === 0) {fail();}
  const logicalFilename = requireString(raw, KEYS.logical_filename);
  if (!isPrivateArtifactFilename(logicalFilename, context.limits)) {fail();}
  const text = readOwnDataValue(raw, KEYS.text);
  if (text.present && text.value !== true) {fail();}
  return Object.freeze({
    maximumBytes: requireBoundedByteCap(raw, KEYS.maximum_bytes, context.limits.maxPrivateArtifactBytes),
    allowedMediaTypes,
    logicalFilename,
    ...(text.present ? { text: true as const } : {}),
  });
}
