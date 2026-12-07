import { descriptorsConfig } from "./config.js";
import { loadIdentityReference } from "../controls/bindings.js";
import { CLOSED_KEYS, KEYS } from "../schema/vocabulary.js";
import { CHECKS, OperationContractError, fail } from "../validation/errors.js";
import { isNonblankString, isPlainJsonArray, isPlainJsonObject, readOwnDataValue, requireClosedKeys } from "../validation/json.js";
import { bounds } from "../validation/options.js";

const { reason_max_characters: REASON_MAX_CHARACTERS, replacements_max_entries: REPLACEMENTS_MAX_ENTRIES } = descriptorsConfig.bounds.deprecation;

export function validateDeprecation(member: object, name: string): void {
  const raw = readOwnDataValue(member, KEYS.deprecated);
  if (!raw.present) return;
  try {
    requireDeprecation(raw.value);
  } catch (error) {
    if (error instanceof OperationContractError) fail(CHECKS.deprecation_malformed, name);
    throw error;
  }
}

export function declaresDeprecation(descriptor: unknown): boolean {
  if (!isPlainJsonObject(descriptor)) return false;
  if (readOwnDataValue(descriptor, KEYS.deprecated).present || declaresDeprecation(readOwnDataValue(descriptor, KEYS.items).value)) return true;
  const members = readOwnDataValue(descriptor, KEYS.members).value;
  return isPlainJsonArray(members, bounds().maxArrayLength) && members.some(declaresDeprecation);
}

function requireDeprecation(value: unknown): void {
  if (!isPlainJsonObject(value)) fail();
  requireClosedKeys(value, CLOSED_KEYS.deprecation);
  const reason = readOwnDataValue(value, KEYS.reason);
  if (!isNonblankString(reason.value) || Array.from(reason.value).length > REASON_MAX_CHARACTERS) fail();
  const replacements = readOwnDataValue(value, KEYS.replacements);
  if (!replacements.present) return;
  if (!isPlainJsonArray(replacements.value, REPLACEMENTS_MAX_ENTRIES) || replacements.value.length === 0) fail();
  const seen = new Map<string, Set<string>>();
  for (const entry of replacements.value) {
    if (!isPlainJsonObject(entry)) fail();
    const { plane, spotultraId } = loadIdentityReference(entry);
    const ids = seen.get(plane) ?? new Set<string>();
    if (ids.has(spotultraId)) fail();
    ids.add(spotultraId);
    seen.set(plane, ids);
  }
}
