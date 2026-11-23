import type { MatchScanResult, NormalizedResponseMatch, ProjectionLimits, ProjectionMatchMetadata, ProjectionMatchOutcome, ProjectionMatchStopReason } from "./types.js";
import { ContractViolation, isRawJsonArray, ownEnumerableDataKeys } from "./primitives.js";
import { isPlainJsonObject, readOwnDataValue, readResponseMemberValue } from "../contracts/index.js";
import { ADDRESS_ROOT, ARRAY_SUFFIX, MEMBER_SEPARATOR, RESPONSE_PREFIX } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { responsesConfig } from "./config.js";

const { codes } = responsesConfig;
const outcomes = codes.match_outcomes as Readonly<Record<keyof typeof codes.match_outcomes, ProjectionMatchOutcome>>;
const stops = codes.stop_reasons as Readonly<Record<keyof typeof codes.stop_reasons, ProjectionMatchStopReason>>;
const memberTypes = shared.contract.member_types;

export function matchMetadata(
  matchOutcome: ProjectionMatchOutcome,
  scannedItems: number,
  scanComplete: boolean,
  stopReason: ProjectionMatchStopReason,
): ProjectionMatchMetadata {
  return Object.freeze({ matchOutcome, scannedItems, scanComplete, stopReason });
}

export function declaredNullAt(
  value: unknown,
  path: string,
  logicalPrefix: string,
  nullableContainers: ReadonlySet<string>,
): boolean {
  if (!isPlainJsonObject(value)) {return false;}
  const segments = path.split(MEMBER_SEPARATOR);
  let current: unknown = value;
  let prefix = logicalPrefix;
  for (const segment of segments) {
    if (!isPlainJsonObject(current)) {return false;}
    const step = readOwnDataValue(current, segment);
    if (!step.present) {return false;}
    prefix = prefix.length === 0 ? segment : `${prefix}${MEMBER_SEPARATOR}${segment}`;
    if (step.value === null) {return nullableContainers.has(`${RESPONSE_PREFIX}${prefix}`);}
    current = step.value;
  }
  return false;
}

export function cloneDataObject(value: object): Record<string, unknown> {
  const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of ownEnumerableDataKeys(value)) {
    const found = readOwnDataValue(value, key);
    if (!found.present) {throw new ContractViolation();}
    output[key] = found.value;
  }
  return output;
}

export function replaceCollection(rawResponse: unknown, path: string, item: unknown): unknown {
  if (path === ADDRESS_ROOT) {return [item];}
  if (!isPlainJsonObject(rawResponse)) {throw new ContractViolation();}
  const exact = readOwnDataValue(rawResponse, path);
  if (exact.present) {
    const output = cloneDataObject(rawResponse);
    output[path] = [item];
    return output;
  }
  const segments = path.split(MEMBER_SEPARATOR);
  const replace = (current: unknown, position: number): unknown => {
    if (!isPlainJsonObject(current)) {throw new ContractViolation();}
    const segment = segments[position];
    if (segment === undefined) {throw new ContractViolation();}
    const output = cloneDataObject(current);
    if (position === segments.length - 1) {output[segment] = [item]; return output;}
    const next = readOwnDataValue(current, segment);
    if (!next.present) {throw new ContractViolation();}
    output[segment] = replace(next.value, position + 1);
    return output;
  };
  return replace(rawResponse, 0);
}

export function rawScalarForMatch(
  item: unknown,
  match: NormalizedResponseMatch,
  nullableContainers: ReadonlySet<string>,
): { readonly kind: "value"; readonly value: string | number | boolean } | { readonly kind: "inactive" } {
  const found = readResponseMemberValue(item, match.leafPath);
  if (found.kind === "container_mismatch") {
    if (declaredNullAt(item, match.leafPath, `${match.collectionPath}${ARRAY_SUFFIX}`, nullableContainers)) {return { kind: "inactive" };}
    throw new ContractViolation();
  }
  if (found.kind === "absent") {
    if (match.leafAlwaysPresent) {throw new ContractViolation();}
    return { kind: "inactive" };
  }
  if (found.value === null) {
    if (match.leafAlwaysPresent && match.leafNullable !== true) {throw new ContractViolation();}
    return { kind: "inactive" };
  }
  const value = found.value;
  const typeMatches = match.leafType === memberTypes.string ? typeof value === "string"
    : match.leafType === memberTypes.integer ? typeof value === "number" && Number.isSafeInteger(value)
    : match.leafType === memberTypes.number ? typeof value === "number" && Number.isFinite(value)
    : typeof value === "boolean";
  if (!typeMatches || match.enumValues !== undefined && !match.enumValues.some((candidate) => candidate === value)) {throw new ContractViolation();}
  return { kind: "value", value: value as string | number | boolean };
}

export function scanResponseMatch(
  rawResponse: unknown,
  match: NormalizedResponseMatch,
  nullableContainers: ReadonlySet<string>,
  collectionComplete: boolean,
  incompleteReason: Extract<ProjectionMatchStopReason, "max_scan_items" | "projection_work_limit">,
  limits: ProjectionLimits,
): MatchScanResult {
  let collection: unknown;
  if (match.rootArray) {
    collection = rawResponse;
  } else {
    const found = readResponseMemberValue(rawResponse, match.collectionPath);
    if (found.kind === "container_mismatch") {
      if (declaredNullAt(rawResponse, match.collectionPath, "", nullableContainers)) {
        return { kind: "result", metadata: matchMetadata(outcomes.no_match, 0, true, stops.end_of_collection) };
      }
      throw new ContractViolation();
    }
    if (found.kind === "absent") {
      if (match.collectionAlwaysPresent) {throw new ContractViolation();}
      return { kind: "result", metadata: matchMetadata(outcomes.no_match, 0, true, stops.end_of_collection) };
    }
    if (found.value === null && (match.collectionNullable === true || nullableContainers.has(`${RESPONSE_PREFIX}${match.collectionPath}`))) {
      return { kind: "result", metadata: matchMetadata(outcomes.no_match, 0, true, stops.end_of_collection) };
    }
    collection = found.value;
  }
  if (!isRawJsonArray(collection)) {throw new ContractViolation();}
  let scannedItems = 0;
  let workUnits = limits.workUnits;
  let matched: unknown;
  const limit = Math.min(collection.length, limits.maxResponseMatchScanItems);
  for (let index = 0; index < limit; index += 1) {
    const cost = 1 + match.leafPath.split(MEMBER_SEPARATOR).length;
    if (workUnits < cost) {
      return { kind: "result", metadata: matchMetadata(outcomes.match_incomplete, scannedItems, false, stops.projection_work_limit) };
    }
    workUnits -= cost;
    const step = readOwnDataValue(collection, String(index));
    if (!step.present) {throw new ContractViolation();}
    scannedItems += 1;
    const scalar = rawScalarForMatch(step.value, match, nullableContainers);
    if (scalar.kind === "value" && scalar.value === match.equals) {
      if (matched !== undefined) {
        return { kind: "result", metadata: matchMetadata(outcomes.multiple_matches, scannedItems, false, stops.second_match) };
      }
      matched = step.value;
    }
  }
  if (collection.length > limits.maxResponseMatchScanItems) {
    return { kind: "result", metadata: matchMetadata(outcomes.match_incomplete, scannedItems, false, stops.max_scan_items) };
  }
  if (!collectionComplete) {
    return { kind: "result", metadata: matchMetadata(outcomes.match_incomplete, scannedItems, false, incompleteReason) };
  }
  if (matched === undefined) {
    return { kind: "result", metadata: matchMetadata(outcomes.no_match, scannedItems, true, stops.end_of_collection) };
  }
  return {
    kind: "unique",
    rawResponse: replaceCollection(rawResponse, match.collectionPath, matched),
    metadata: matchMetadata(outcomes.unique, scannedItems, true, stops.end_of_collection),
  };
}
