import type { RequestBodySection, RequestDescriptor, RequestMember, ResponseDescriptor, ResponseVariant } from "../model/types.js";
import { shared } from "../../shared/config.js";
import { contractsConfig } from "../config.js";
import { CLOSED_KEYS, KEYS, PATTERNS, TYPES } from "../schema/vocabulary.js";
import { requireBoundedByteCap } from "./inline.js";
import { fail } from "../validation/errors.js";
import { isPlainJsonArray, isPlainJsonObject, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";
import { activeContractLimits, bounds } from "../validation/options.js";
import type { ContractLimits } from "../validation/options.js";

export function isPrivateArtifactFilename(value: unknown, explicitLimits?: Pick<ContractLimits, "maxPrivateFilenameLength">): value is string {
  const maximum = explicitLimits?.maxPrivateFilenameLength ?? activeContractLimits()?.maxPrivateFilenameLength;
  return maximum !== undefined && typeof value === "string"
    && value.length >= 1 && value.length <= maximum
    && PATTERNS.private_filename.test(value)
    && !value.includes(shared.paths.parent_segment);
}

export function isPrivateArtifactMediaType(value: unknown, explicitLimits?: Pick<ContractLimits, "maxPrivateMediaTypeLength">): value is string {
  const maximum = explicitLimits?.maxPrivateMediaTypeLength ?? activeContractLimits()?.maxPrivateMediaTypeLength;
  return maximum !== undefined && typeof value === "string"
    && value.length >= 1 && value.length <= maximum
    && PATTERNS.private_media_type.test(value);
}

export function readSortedUniqueStrings(
  obj: object,
  key: string,
  maximum: number,
  admits: (value: unknown) => boolean,
): readonly string[] {
  const found = readOwnDataValue(obj, key);
  if (!found.present || !isPlainJsonArray(found.value, bounds().maxArrayLength) || found.value.length > maximum) {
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
    || requireString(raw, KEYS.field_name) !== contractsConfig.grammar.multipart_part_name
  ) {
    fail();
  }
  const allowedFilenames = readSortedUniqueStrings(raw, KEYS.allowed_filenames, bounds().maxPrivateFileNames, isPrivateArtifactFilename);
  const allowedExtensions = readSortedUniqueStrings(
    raw,
    KEYS.allowed_extensions,
    bounds().maxPrivateFileNames,
    (value) => typeof value === "string" && value.length <= bounds().maxPrivateExtensionLength && PATTERNS.private_extension.test(value),
  );
  const total = allowedFilenames.length + allowedExtensions.length;
  if (total < 1 || total > bounds().maxPrivateFileNames) {fail();}
  const allowedMediaTypes = readSortedUniqueStrings(raw, KEYS.allowed_media_types, bounds().maxPrivateMediaTypes, isPrivateArtifactMediaType);
  if (allowedMediaTypes.length === 0) {fail();}
  return Object.freeze({
    fieldName: contractsConfig.grammar.multipart_part_name as "file",
    maximumBytes: requireBoundedByteCap(raw, KEYS.maximum_bytes, bounds().maxPrivateArtifactBytes),
    allowedFilenames,
    allowedExtensions,
    allowedMediaTypes,
  });
}

export function loadPrivateArtifactOutput(
  raw: unknown,
  root: ResponseDescriptor | null,
): NonNullable<ResponseVariant["privateArtifactOutput"]> {
  if (!isPlainJsonObject(raw)) {fail();}
  requireClosedKeys(raw, CLOSED_KEYS.private_artifact_output);
  if (root === null || !(root.type === TYPES.binary || (root.type === TYPES.string && root.binaryFormat === true))) {fail();}
  const allowedMediaTypes = readSortedUniqueStrings(raw, KEYS.allowed_media_types, bounds().maxPrivateMediaTypes, isPrivateArtifactMediaType);
  if (allowedMediaTypes.length === 0) {fail();}
  const logicalFilename = requireString(raw, KEYS.logical_filename);
  if (!isPrivateArtifactFilename(logicalFilename)) {fail();}
  return Object.freeze({
    maximumBytes: requireBoundedByteCap(raw, KEYS.maximum_bytes, bounds().maxPrivateArtifactBytes),
    allowedMediaTypes,
    logicalFilename,
  });
}
