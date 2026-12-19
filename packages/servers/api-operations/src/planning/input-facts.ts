import { ref, type StepContext } from "./step-context.js";
import { KEYS, isObject, isUnder, readPath, requestAddress, shortMember, sourcesConfig, type IdentitySource, type JsonObject, type JsonValue, type MatchFilter, type ValueMember } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import type { InputState, PlanInput } from "./types.js";
import type { OfferedValues } from "./build-types.js";

const { refs } = planningConfig;

export function enclosingAddress(address: string, separator: string): string {
  const end = address.lastIndexOf(separator);
  return end < 0 ? "" : address.slice(0, end + separator.length);
}

export function containerOf(address: string): string {
  const enclosing = enclosingAddress(address, sourcesConfig.addresses.member_separator);
  const section = requestAddress(address)?.section;
  return enclosing.length > 0 || section === undefined ? enclosing : section + sourcesConfig.addresses.separator;
}

export function isWithin(member: string, address: string): boolean {
  return isUnder(member, address) || requestAddress(address)?.path.length === 0 && member.startsWith(address);
}

export function rowOf(address: string): string | undefined {
  const marker = sourcesConfig.addresses.array_marker;
  const at = address.lastIndexOf(marker);
  return at < 0 ? undefined : address.slice(0, at + marker.length);
}

export function listedValues(values: readonly JsonValue[]): OfferedValues {
  return { current: values, view: { values: [...values] } };
}

export function elementValue(element: JsonObject, path: string): JsonValue | undefined {
  if (Object.hasOwn(element, path)) return element[path];
  const at = path.indexOf(refs.element_list_marker);
  if (at < 0) return readPath(element, path.split(refs.member_separator)) as JsonValue | undefined;
  const inner = readPath(element, path.slice(0, at).split(refs.member_separator));
  if (!Array.isArray(inner)) return undefined;
  const values = inner.map((entry) => (isObject(entry) ? elementValue(entry, path.slice(at + refs.element_list_marker.length)) : undefined));
  return values.every((value) => value === undefined) ? undefined : values.map((value) => value ?? null);
}

export function elementKey(name: string): string {
  return name.split(refs.member_separator)[0]!.split(refs.array_marker)[0]!;
}

export function leaves(value: JsonValue): JsonValue[] {
  return Array.isArray(value) ? value.flatMap(leaves) : [value];
}

export function reshaped(value: JsonValue, mapped: JsonValue[]): JsonValue {
  return Array.isArray(value) ? value.map((entry) => reshaped(entry, mapped)) : mapped.shift()!;
}

export function filterText(filter: MatchFilter, source: IdentitySource, match: Readonly<Record<string, JsonValue>> | undefined): string | undefined {
  const pairs = Object.entries(match ?? {});
  if (!pairs.length || pairs.some(([, value]) => typeof value !== "string")) return undefined;
  return pairs.map(([member, value]) => shortMember(source[KEYS.records], member) + filter[KEYS.between] + filter[KEYS.escape].reduce((text, entry) => text.split(entry[KEYS.text]).join(entry[KEYS.as]), value as string) + filter[KEYS.after]).join(filter[KEYS.join]);
}

export function baseInput(context: StepContext, member: ValueMember, required: boolean, state: InputState, extra: Partial<PlanInput> = {}): PlanInput {
    const deprecated = context.form.deprecated?.(member[KEYS.member]);
    return { ref: ref(context.key, member[KEYS.member]), step: context.key, member: member[KEYS.member], kind: member[KEYS.kind], required, state, ...(deprecated === undefined ? {} : { deprecated }), ...extra };
  }
