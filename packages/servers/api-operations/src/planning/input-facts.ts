import { ref, type StepContext } from "./step-context.js";
import { KEYS, addressParts, isObject, isArrayMember, isUnder, requestAddress, shortMember, takesList, ARRAY_MEMBER_PREFIX, shared, type Choice, type IdentitySource, type JsonObject, type JobState, type JsonValue, type MatchFilter, type ValueMember } from "@spotultra/server-core";
import { bindings, states, takes } from "./codes.js";
import { planningConfig } from "./config.js";
import type { FileFill, InputState, PlanInput } from "./types.js";
import type { OfferedValues } from "./build-types.js";
import { mapAllowedValue } from "./words.js";
import { presentList, type Held } from "./element-answers.js";

const { refs } = planningConfig;

export function bodyAddress(path: string): string {
  return refs.body_section + shared.addresses.location_separator + path;
}

export function shortReturned(returns: string): string {
  return addressParts(returns).path;
}

export function definitionMembers(input: string): { readonly format: string; readonly path: string } {
  const within = input + shared.addresses.member_separator;
  return { format: within + refs.definition_input.format, path: within + refs.definition_input.path };
}

export function enclosingAddress(address: string, separator: string): string {
  const end = address.lastIndexOf(separator);
  return end < 0 ? "" : address.slice(0, end + separator.length);
}

export function containerOf(address: string): string {
  const enclosing = enclosingAddress(address, shared.addresses.member_separator);
  const section = requestAddress(address)?.section;
  return enclosing.length > 0 || section === undefined ? enclosing : section + shared.addresses.location_separator;
}

export function isWithin(member: string, address: string): boolean {
  return isUnder(member, address) || requestAddress(address)?.path.length === 0 && member.startsWith(address);
}

export function rowOf(address: string): string | undefined {
  const marker = shared.addresses.array_suffix;
  const at = address.lastIndexOf(marker);
  return at < 0 ? undefined : address.slice(0, at + marker.length);
}

export function isComposed(input: PlanInput): boolean {
  return input.state === states.fixed && input.binding === undefined;
}

export function listedValues(values: readonly JsonValue[]): OfferedValues {
  return { current: values, view: { values: [...values] } };
}

export function elementValue(element: JsonObject, path: string): Held {
  if (Object.hasOwn(element, path)) return element[path];
  const key = elementKey(path);
  const inner = Object.hasOwn(element, key) ? element[key] : undefined;
  const rest = path.slice(key.length);
  if (rest.startsWith(ARRAY_MEMBER_PREFIX) && Array.isArray(inner)) return presentList(inner.map((entry) => (isObject(entry) ? elementValue(entry, rest.slice(ARRAY_MEMBER_PREFIX.length)) : undefined)));
  return rest.startsWith(shared.addresses.member_separator) && isObject(inner) ? elementValue(inner, rest.slice(shared.addresses.member_separator.length)) : undefined;
}

export function holdsOnly(element: JsonObject, names: readonly string[]): boolean {
  const filled = (value: JsonValue, inner: readonly string[]): boolean => isObject(value) && Object.keys(value).length > 0 && holdsOnly(value, inner);
  return Object.entries(element).every(([key, value]) => {
    if (names.includes(key)) return true;
    if (key !== elementKey(key)) return false;
    const under = (marker: string): string[] => names.filter((name) => name.startsWith(key + marker)).map((name) => name.slice(key.length + marker.length));
    const [entries, members] = [under(ARRAY_MEMBER_PREFIX), under(shared.addresses.member_separator)];
    return Array.isArray(value) ? entries.length > 0 && value.every((entry) => filled(entry, entries)) : members.length > 0 && filled(value, members);
  });
}

function elementKey(name: string): string {
  return name.split(shared.addresses.member_separator)[0]!.split(shared.addresses.array_suffix)[0]!;
}

export function leaves(value: JsonValue): JsonValue[] {
  return Array.isArray(value) ? value.flatMap(leaves) : value === null ? [] : [value];
}

export function reshaped(value: JsonValue, mapped: JsonValue[]): JsonValue {
  return Array.isArray(value) ? value.map((entry) => reshaped(entry, mapped)) : value === null ? null : mapped.shift()!;
}

export function filterText(filter: MatchFilter, source: IdentitySource, match: Readonly<Record<string, JsonValue>> | undefined): string | undefined {
  const pairs = Object.entries(match ?? {});
  if (!pairs.length || pairs.some(([, value]) => typeof value !== "string")) return undefined;
  return pairs.map(([member, value]) => shortMember(source[KEYS.records], member) + filter[KEYS.between] + filter[KEYS.escape].reduce((text, entry) => text.split(entry[KEYS.text]).join(entry[KEYS.as]), value as string) + filter[KEYS.after]).join(filter[KEYS.join]);
}

export function baseInput(context: StepContext, member: ValueMember, required: boolean, state: InputState, extra: Partial<PlanInput> = {}): PlanInput {
    const deprecated = context.form.deprecated(member[KEYS.member]);
    return { ref: ref(context.key, member[KEYS.member]), step: context.key, member: member[KEYS.member], kind: member[KEYS.kind], required, state, ...(deprecated === undefined ? {} : { deprecated }), ...extra };
  }

export function unindexed(path: string): string {
  const { index_open: open, index_close: close } = shared.addresses;
  return path.split(open).map((part, at) => at === 0 ? part : part.slice(part.indexOf(close))).join(open);
}

export function acceptsList(context: StepContext, member: ValueMember): boolean {
  return takesList(member) || context.form.takesArray(member[KEYS.member]);
}

function inRow(member: ValueMember): boolean {
  return member[KEYS.member].includes(ARRAY_MEMBER_PREFIX);
}

export function listInRow(context: StepContext, member: ValueMember): boolean {
  return inRow(member) && context.form.takesArray(member[KEYS.member]);
}

export function oneOf(returns: string): Pick<FileFill, "takes"> {
  return isArrayMember(returns) ? { takes: takes.one } : {};
}

function shapeFor(context: StepContext, member: ValueMember, returns: string): Pick<FileFill, "takes"> {
  if (!acceptsList(context, member)) return oneOf(returns);
  return inRow(member) || isArrayMember(returns) ? {} : { takes: takes.list };
}

export function suppliedInput(context: StepContext, member: ValueMember, required: boolean, step: string, returns: string, state?: JobState): PlanInput {
  return baseInput(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step, returns, ...shapeFor(context, member, returns), ...(state === undefined ? {} : { state }) } });
}

export function branchNames(choice: Choice): JsonValue[] {
  return choice[KEYS.branches].map((branch) => branch[KEYS.name] ?? branch[KEYS.value] ?? null);
}

export function branchIndex(choice: Choice, given: JsonValue): number {
  const names = branchNames(choice);
  const mapped = mapAllowedValue(given, names);
  return mapped === undefined ? -1 : names.findIndex((name) => name === mapped);
}
