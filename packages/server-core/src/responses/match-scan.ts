import { scalarMatches } from "../contracts/schema/scalar.js";
import type { MatchSlice, MatchScanResult, NormalizedResponseMatch, ProjectionLimits, ProjectionRuntimeOptions, ProjectionMatchMetadata, ProjectionMatchOutcome, ProjectionMatchStopReason } from "./types.js";
import { ContractViolation } from "./errors.js";
import { isRawJsonArray, ownEnumerableDataKeys } from "./json.js";
import { isPlainJsonObject, readOwnDataValue, readResponseMemberValue } from "../contracts/index.js";
import { ADDRESS_ROOT, ARRAY_SUFFIX, MEMBER_SEPARATOR, RESPONSE_PREFIX } from "../shared/addresses.js";
import { responsesConfig } from "./config.js";

const { codes } = responsesConfig;
const outcomes = codes.match_outcomes as Readonly<Record<keyof typeof codes.match_outcomes, ProjectionMatchOutcome>>;
const stops = codes.stop_reasons as Readonly<Record<keyof typeof codes.stop_reasons, ProjectionMatchStopReason>>;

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
  if (!scalarMatches(match.leafType, value) || match.enumValues !== undefined && !match.enumValues.some((candidate) => candidate === value)) {throw new ContractViolation();}
  return { kind: "value", value: value as string | number | boolean };
}

export function scanMatchItems(
  collection: readonly unknown[], match: NormalizedResponseMatch, nullableContainers: ReadonlySet<string>,
  limits: ProjectionLimits, start: number, cooperative: boolean, record: (item: unknown, index: number) => boolean,
): { readonly offset: number; readonly reason: ProjectionMatchStopReason } {
  let workUnits = limits.workUnits;
  const cost = 1 + match.leafPath.split(MEMBER_SEPARATOR).length;
  const deadline = cooperative ? performance.now() + (match.sliceMs ?? responsesConfig.projection.match_slice_ms) : undefined;
  for (let index = start; index < collection.length; index += 1) {
    const timeUp = deadline !== undefined && index > start && performance.now() >= deadline;
    if ((workUnits < cost && (!cooperative || index > start)) || timeUp) {
      return { offset: index, reason: timeUp ? stops.match_slice_time : stops.projection_work_limit };
    }
    workUnits -= cost;
    const step = readOwnDataValue(collection, String(index));
    if (!step.present) throw new ContractViolation();
    const scalar = rawScalarForMatch(step.value, match, nullableContainers);
    if (scalar.kind === "value" && scalar.value === match.equals && record(step.value, index)) {
      return { offset: index + 1, reason: stops.second_match };
    }
  }
  return { offset: collection.length, reason: stops.end_of_collection };
}

export function scanResponseMatch(
  rawResponse: unknown,
  match: NormalizedResponseMatch,
  nullableContainers: ReadonlySet<string>,
  collectionComplete: boolean,
  incompleteReason: NonNullable<ProjectionRuntimeOptions["matchIncompleteReason"]>,
  limits: ProjectionLimits,
  slice?: MatchSlice,
): MatchScanResult {
  let collection: unknown;
  if (match.rootArray) {
    collection = rawResponse;
  } else {
    const found = readResponseMemberValue(rawResponse, match.collectionPath);
    if (found.kind === "container_mismatch") {
      if (!declaredNullAt(rawResponse, match.collectionPath, "", nullableContainers)) {throw new ContractViolation();}
      collection = [];
    } else if (found.kind === "absent") {
      if (match.collectionAlwaysPresent) {throw new ContractViolation();}
      collection = [];
    } else if (found.value === null && (match.collectionNullable === true || nullableContainers.has(`${RESPONSE_PREFIX}${match.collectionPath}`))) {
      collection = [];
    } else {
      collection = found.value;
    }
  }
  if (!isRawJsonArray(collection)) {throw new ContractViolation();}
  let matchedIndex = slice?.from?.matchedIndex;
  const { offset: scannedItems, reason } = scanMatchItems(collection, match, nullableContainers, limits, slice?.from?.offset ?? 0, slice !== undefined, (_item, index) => {
    if (matchedIndex !== undefined) return true;
    matchedIndex = index;
    return false;
  });
  if (reason === stops.second_match) return { kind: "result", metadata: matchMetadata(outcomes.multiple_matches, scannedItems, false, reason) };
  if (reason !== stops.end_of_collection) {
    if (slice) slice.next = { offset: scannedItems, ...(matchedIndex === undefined ? {} : { matchedIndex }) };
    return { kind: "result", metadata: matchMetadata(outcomes.match_incomplete, scannedItems, false, reason) };
  }
  if (!collectionComplete) {
    return { kind: "result", metadata: matchMetadata(outcomes.match_incomplete, scannedItems, false, incompleteReason) };
  }
  if (matchedIndex === undefined) {
    return { kind: "result", metadata: matchMetadata(outcomes.no_match, scannedItems, true, stops.end_of_collection) };
  }
  const metadata = matchMetadata(outcomes.unique, scannedItems, true, stops.end_of_collection);
  if (slice) slice.verified = { checkpoint: { offset: scannedItems, matchedIndex }, metadata };
  return { kind: "unique", rawResponse: replaceCollection(rawResponse, match.collectionPath, readOwnDataValue(collection, String(matchedIndex)).value), metadata };
}
