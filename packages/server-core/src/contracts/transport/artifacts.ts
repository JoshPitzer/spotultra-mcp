import type { ContractValidationContext } from "../validation/options.js";
import type { NameByOpening, ResponseDescriptor, ResponseVariant } from "../model/types.js";
import { holdsBytes } from "../response/paths.js";
import { shared } from "../../shared/config.js";
import { canOpen } from "../../shared/opening.js";
import { CLOSED_KEYS, KEYS, PATTERNS, TYPES } from "../schema/vocabulary.js";
import { readSortedUniqueStrings, requireBoundedByteCap } from "./inline.js";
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
  if (root === null || !holdsBytes(root)) {fail();}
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
