import type { JsonScalar, LoadedOperationContract, ResponseDescriptor, ResponseMember, ScalarType } from "../contracts/index.js";
import type { NormalizedResponseMatch, ProjectionLimits } from "./types.js";
import { deepFreeze, ownEnumerableDataKeys, readRequestValue, validProjectionLimits } from "./primitives.js";
import { SCALAR_TYPES, hasLoaderProvenance, isPlainJsonObject, responseDescriptorAt, utf8Bytes } from "../contracts/index.js";
import { pattern } from "../shared/pattern.js";
import { shared } from "../shared/config.js";
import { responsesConfig } from "./config.js";
import { ADDRESS_ROOT, ARRAY_SUFFIX, INDEX_OPEN, MEMBER_SEPARATOR, RESPONSE_PREFIX } from "../shared/addresses.js";
import { ARRAY_MARKERS, LEADING_MEMBER_SEPARATOR, UNCLOSED_INDEX } from "./address.js";

const { formats } = responsesConfig;

const formatPatterns = {
  uuid: pattern(formats.patterns.uuid),
  date: pattern(shared.formats.patterns.date),
  dateTime: pattern(shared.formats.patterns.date_time),
  email: pattern(formats.patterns.email),
};

const MATCH_INPUT_SHAPE: Readonly<Record<keyof Pick<NormalizedResponseMatch, "path" | "equals">, true>> = { path: true, equals: true };

const MATCH_INPUT_KEYS: readonly string[] = Object.keys(MATCH_INPUT_SHAPE);

export const NORMALIZED_MATCHES = new WeakSet<object>();

export function matchFormat(value: string | number | boolean, descriptor: ResponseDescriptor | ResponseMember): boolean {
  const format = descriptor.format;
  const names = shared.formats.names;
  if (format === undefined || format === names.unconstrained_string) {return true;}
  if (descriptor.type === "integer") {
    return typeof value === "number" && (format === names.int32 ? value >= shared.formats.int32.minimum && value <= shared.formats.int32.maximum : format === names.int64 && Number.isSafeInteger(value));
  }
  if (descriptor.type === "number") {return typeof value === "number" && format === names.double && Number.isFinite(value);}
  if (typeof value !== "string") {return false;}
  if (format === names.uuid) {return formatPatterns.uuid.test(value);}
  if (format === names.date) {
    const match = formatPatterns.date.exec(value);
    if (match === null) {return false;}
    const date = new Date(`${value}${formats.date_midnight_suffix}`);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
  }
  if (format === names.date_time) {return formatPatterns.dateTime.test(value) && Number.isFinite(Date.parse(value));}
  if (format === names.email) {return formatPatterns.email.test(value);}
  if (format === names.uri) {try {return new URL(value).toString().length > 0;} catch {return false;}}
  return false;
}

function descriptorAcceptsValue(value: string | number | boolean, descriptor: ResponseDescriptor | ResponseMember): boolean {
  return descriptor.type === "string" ? typeof value === "string"
    : descriptor.type === "integer" ? typeof value === "number" && Number.isSafeInteger(value)
    : descriptor.type === "number" ? typeof value === "number" && Number.isFinite(value)
    : descriptor.type === "boolean" && typeof value === "boolean";
}

function pathsOrIndexesOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}${MEMBER_SEPARATOR}`) || right.startsWith(`${left}${MEMBER_SEPARATOR}`) || left.startsWith(`${right}${INDEX_OPEN}`) || right.startsWith(`${left}${INDEX_OPEN}`);
}

export function normalizeResponseMatch(
  contract: LoadedOperationContract,
  input: unknown,
  enums: ReadonlyMap<number, { readonly values: readonly JsonScalar[]; readonly closed: boolean }> = new Map(),
  limits?: ProjectionLimits,
): NormalizedResponseMatch | null {
  if (!validProjectionLimits(limits)) {return null;}
  if (!hasLoaderProvenance(contract) || contract.method !== shared.http.methods.get || !isPlainJsonObject(input)) {return null;}
  let keys: readonly string[];
  try {keys = ownEnumerableDataKeys(input);} catch {return null;}
  if (keys.length !== MATCH_INPUT_KEYS.length || !MATCH_INPUT_KEYS.every((key) => keys.includes(key))) {return null;}
  const pathRaw = readRequestValue(input, "path");
  const equalsRaw = readRequestValue(input, "equals");
  if (!pathRaw.present || typeof pathRaw.value !== "string" || pathRaw.value.trim() !== pathRaw.value || !pathRaw.value.startsWith(RESPONSE_PREFIX) || utf8Bytes(pathRaw.value) > limits.maxPathBytes) {return null;}
  const equals = equalsRaw.value;
  if (!(typeof equals === "boolean" || typeof equals === "number" && Number.isFinite(equals) || typeof equals === "string" && utf8Bytes(equals) <= limits.maxPathBytes)) {return null;}
  const path = pathRaw.value;
  if ((path.match(ARRAY_MARKERS) ?? []).length !== 1 || UNCLOSED_INDEX.test(path) || path.endsWith(ARRAY_SUFFIX)) {return null;}
  const logicalPath = path.slice(RESPONSE_PREFIX.length);
  const arrayAt = logicalPath.indexOf(ARRAY_SUFFIX);
  const collectionPath = logicalPath.slice(0, arrayAt);
  const leafPath = logicalPath.slice(arrayAt + ARRAY_SUFFIX.length).replace(LEADING_MEMBER_SEPARATOR, "");
  if (collectionPath.length === 0 || leafPath.length === 0) {return null;}
  const variants = contract.responseVariants;
  if (variants.length === 0) {return null;}
  let normalized: Omit<NormalizedResponseMatch, "path" | "equals" | "collectionPath" | "leafPath" | "rootArray"> | null = null;
  for (const variant of variants) {
    if (
      variant.root === null ||
      variant.lifecycle.kind !== "terminal" ||
      variant.pagination !== undefined && variant.pagination.collectionPath !== collectionPath ||
      !variant.selectablePaths.includes(path)
    ) {return null;}
    if ((variant.discriminators ?? []).some((definition) =>
      pathsOrIndexesOverlap(logicalPath, definition.path) || definition.branches.some((branch) => branch.members.some((member) => pathsOrIndexesOverlap(logicalPath, member)))
    )) {return null;}
    const rootArray = collectionPath === ADDRESS_ROOT;
    const collection = rootArray ? variant.root : responseDescriptorAt(variant.root, collectionPath);
    const leaf = responseDescriptorAt(variant.root, logicalPath);
    if (collection?.type !== "array" || collection.items === undefined || leaf === null || !SCALAR_TYPES.has(leaf.type) || leaf.binaryFormat || leaf.aliases !== undefined || leaf.coercion !== undefined || leaf.sensitivity !== undefined || !descriptorAcceptsValue(equals as string | number | boolean, leaf) || !matchFormat(equals as string | number | boolean, leaf)) {return null;}
    const enumValues = leaf.enum_ref === undefined ? undefined : enums.get(leaf.enum_ref)?.values;
    if (leaf.enum_ref !== undefined && (enumValues === undefined || !enumValues.some((candidate) => candidate === equals))) {return null;}
    const candidate = {
      collectionAlwaysPresent: "alwaysPresent" in collection ? collection.alwaysPresent === true : true,
      leafAlwaysPresent: "alwaysPresent" in leaf ? leaf.alwaysPresent === true : true,
      leafNullable: leaf.nullable ?? ("alwaysPresent" in leaf && leaf.alwaysPresent !== true),
      collectionNullable: collection.nullable === true,
      leafType: leaf.type as ScalarType,
      ...(enumValues === undefined ? {} : { enumValues }),
    };
    if (normalized !== null && JSON.stringify(normalized) !== JSON.stringify(candidate)) {return null;}
    normalized = candidate;
  }
  if (normalized === null) {return null;}
  const result = deepFreeze({ path, equals: equals as string | number | boolean, collectionPath, leafPath, rootArray: collectionPath === ADDRESS_ROOT, ...normalized });
  NORMALIZED_MATCHES.add(result);
  return result;
}
