import type { JsonScalar, LoadedOperationContract, ResponseDescriptor, ResponseMember, ScalarType } from "../contracts/index.js";
import type { NormalizedResponseMatch, ProjectionLimits } from "./types.js";
import { deepFreeze, ownEnumerableDataKeys, readRequestValue, validProjectionLimits } from "./primitives.js";
import { SCALAR_TYPES, hasLoaderProvenance, isPlainJsonObject, responseDescriptorAt, utf8Bytes } from "../contracts/index.js";
import { contractsConfig } from "../contracts/config.js";
import { pattern } from "../shared/pattern.js";
import { shared } from "../shared/config.js";
import { responsesConfig } from "./config.js";
import { ADDRESS_ROOT, ARRAY_SUFFIX, INDEX_OPEN, MEMBER_SEPARATOR, RESPONSE_PREFIX } from "../shared/addresses.js";
import { ARRAY_MARKERS, LEADING_MEMBER_SEPARATOR, UNCLOSED_INDEX } from "./address.js";

const { formats } = responsesConfig;
const memberTypes = shared.contract.member_types;
const terminalLifecycle = contractsConfig.grammar.lifecycle_kinds.terminal;

const formatPatterns = {
  uuid: pattern(formats.patterns.uuid),
  date: pattern(shared.formats.patterns.date),
  dateTime: pattern(shared.formats.patterns.date_time),
  email: pattern(formats.patterns.email),
};

const matchInput = responsesConfig.projection.match_input;

const MATCH_INPUT_KEYS: readonly string[] = Object.values(matchInput);

export const NORMALIZED_MATCHES = new WeakSet<object>();

export interface ResponseMatchRefusal {
  readonly refused: string;
}

const refused: Readonly<Record<keyof typeof responsesConfig.diagnostics.match_refused, ResponseMatchRefusal>> = Object.freeze(Object.fromEntries(Object.entries(responsesConfig.diagnostics.match_refused).map(([key, reason]) => [key, Object.freeze({ refused: reason })])) as Record<keyof typeof responsesConfig.diagnostics.match_refused, ResponseMatchRefusal>);

export function matchFormat(value: string | number | boolean, descriptor: ResponseDescriptor | ResponseMember): boolean {
  const format = descriptor.format;
  const names = shared.formats.names;
  if (format === undefined || format === names.unconstrained_string) {return true;}
  if (descriptor.type === memberTypes.integer) {
    return typeof value === "number" && (format === names.int32 ? value >= shared.formats.int32.minimum && value <= shared.formats.int32.maximum : format === names.int64 && Number.isSafeInteger(value));
  }
  if (descriptor.type === memberTypes.number) {return typeof value === "number" && format === names.double && Number.isFinite(value);}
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
  return descriptor.type === memberTypes.string ? typeof value === "string"
    : descriptor.type === memberTypes.integer ? typeof value === "number" && Number.isSafeInteger(value)
    : descriptor.type === memberTypes.number ? typeof value === "number" && Number.isFinite(value)
    : descriptor.type === memberTypes.boolean && typeof value === "boolean";
}

function pathsOrIndexesOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}${MEMBER_SEPARATOR}`) || right.startsWith(`${left}${MEMBER_SEPARATOR}`) || left.startsWith(`${right}${INDEX_OPEN}`) || right.startsWith(`${left}${INDEX_OPEN}`);
}

export function normalizeResponseMatch(
  contract: LoadedOperationContract,
  input: unknown,
  enums: ReadonlyMap<number, { readonly values: readonly JsonScalar[]; readonly closed: boolean }> = new Map(),
  limits?: ProjectionLimits,
): NormalizedResponseMatch | ResponseMatchRefusal {
  if (!validProjectionLimits(limits)) {return refused.internal;}
  if (!hasLoaderProvenance(contract)) {return refused.internal;}
  if (contract.method !== shared.http.methods.get) {return refused.method;}
  if (!isPlainJsonObject(input)) {return refused.shape;}
  let keys: readonly string[];
  try {keys = ownEnumerableDataKeys(input);} catch {return refused.shape;}
  if (keys.length !== MATCH_INPUT_KEYS.length || !MATCH_INPUT_KEYS.every((key) => keys.includes(key))) {return refused.shape;}
  const pathRaw = readRequestValue(input, matchInput.path);
  const equalsRaw = readRequestValue(input, matchInput.equals);
  if (!pathRaw.present || typeof pathRaw.value !== "string" || pathRaw.value.trim() !== pathRaw.value || !pathRaw.value.startsWith(RESPONSE_PREFIX) || utf8Bytes(pathRaw.value) > limits.maxPathBytes) {return refused.shape;}
  const equals = equalsRaw.value;
  if (!(typeof equals === "boolean" || typeof equals === "number" && Number.isFinite(equals) || typeof equals === "string" && utf8Bytes(equals) <= limits.maxPathBytes)) {return refused.shape;}
  const path = pathRaw.value;
  if ((path.match(ARRAY_MARKERS) ?? []).length !== 1 || UNCLOSED_INDEX.test(path) || path.endsWith(ARRAY_SUFFIX)) {return refused.shape;}
  const logicalPath = path.slice(RESPONSE_PREFIX.length);
  const arrayAt = logicalPath.indexOf(ARRAY_SUFFIX);
  const collectionPath = logicalPath.slice(0, arrayAt);
  const leafPath = logicalPath.slice(arrayAt + ARRAY_SUFFIX.length).replace(LEADING_MEMBER_SEPARATOR, "");
  if (collectionPath.length === 0 || leafPath.length === 0) {return refused.shape;}
  const variants = contract.responseVariants;
  if (variants.length === 0) {return refused.internal;}
  let normalized: Omit<NormalizedResponseMatch, "path" | "equals" | "collectionPath" | "leafPath" | "rootArray"> | null = null;
  for (const variant of variants) {
    if (
      variant.root === null ||
      variant.lifecycle.kind !== terminalLifecycle ||
      variant.pagination !== undefined && variant.pagination.collectionPath !== collectionPath ||
      !variant.selectablePaths.includes(path)
    ) {return refused.path;}
    if ((variant.discriminators ?? []).some((definition) =>
      pathsOrIndexesOverlap(logicalPath, definition.path) || definition.branches.some((branch) => branch.members.some((member) => pathsOrIndexesOverlap(logicalPath, member)))
    )) {return refused.discriminated;}
    const rootArray = collectionPath === ADDRESS_ROOT;
    const collection = rootArray ? variant.root : responseDescriptorAt(variant.root, collectionPath);
    const leaf = responseDescriptorAt(variant.root, logicalPath);
    if (collection?.type !== memberTypes.array || collection.items === undefined || leaf === null || !SCALAR_TYPES.has(leaf.type) || leaf.binaryFormat || leaf.aliases !== undefined || leaf.coercion !== undefined || leaf.sensitivity !== undefined) {return refused.path;}
    if (!descriptorAcceptsValue(equals as string | number | boolean, leaf) || !matchFormat(equals as string | number | boolean, leaf)) {return refused.value;}
    const enumValues = leaf.enum_ref === undefined ? undefined : enums.get(leaf.enum_ref)?.values;
    if (leaf.enum_ref !== undefined && (enumValues === undefined || !enumValues.some((candidate) => candidate === equals))) {return refused.value;}
    const candidate = {
      collectionAlwaysPresent: "alwaysPresent" in collection ? collection.alwaysPresent === true : true,
      leafAlwaysPresent: "alwaysPresent" in leaf ? leaf.alwaysPresent === true : true,
      leafNullable: leaf.nullable ?? ("alwaysPresent" in leaf && leaf.alwaysPresent !== true),
      collectionNullable: collection.nullable === true,
      leafType: leaf.type as ScalarType,
      ...(enumValues === undefined ? {} : { enumValues }),
    };
    if (normalized !== null && JSON.stringify(normalized) !== JSON.stringify(candidate)) {return refused.internal;}
    normalized = candidate;
  }
  if (normalized === null) {return refused.internal;}
  const result = deepFreeze({ path, equals: equals as string | number | boolean, collectionPath, leafPath, rootArray: collectionPath === ADDRESS_ROOT, ...normalized });
  NORMALIZED_MATCHES.add(result);
  return result;
}
