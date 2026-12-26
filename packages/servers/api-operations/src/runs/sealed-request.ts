import { addressParts, interleave, isObject, pattern, requestAddress, shared, sourcesConfig, type ComposedInvocation } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { PendingValue } from "./types.js";

const { limits, texts } = runsConfig;
const { array_marker: arrayMarker, member_separator: memberSeparator } = sourcesConfig.addresses;
const { locations } = shared.addresses;
const { separator: pathSeparator } = shared.paths;
const { query_start: queryStart, query_separator: querySeparator, query_assignment: queryAssignment } = limits.url;
const placeholder = pattern(limits.placeholder);

type Display = ComposedInvocation["display"];
type References = ReadonlyMap<string, string>;

export function pendingReference({ step, returns }: PendingValue): string {
  return interleave(texts.pending_value, [step, addressParts(returns).path]);
}

function placed(value: unknown, path: readonly string[], reference: string): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return reference;
  if (!isObject(value)) return value;
  const many = head.endsWith(arrayMarker);
  const name = many ? head.slice(0, -arrayMarker.length) : head;
  const held: unknown = value[name];
  if (held === undefined) return value;
  return { ...value, [name]: many && Array.isArray(held) ? held.map((entry) => placed(entry, rest, reference)) : placed(held, rest, reference) };
}

function referencesAt(location: string, pending: readonly PendingValue[]): References {
  return new Map(pending.flatMap((entry) => {
    const address = requestAddress(entry.member);
    return entry.text !== undefined || address?.location !== location ? [] : [[address.path, pendingReference(entry)] as const];
  }));
}

function shownPath(url: string, template: string, references: References): string {
  const segments = url.split(pathSeparator);
  const named = template.split(pathSeparator).filter((segment) => segment.length > 0).map((segment) => ({ segment, parameter: placeholder.exec(segment)?.[1] }));
  const last = named.findLastIndex(({ parameter }) => parameter !== undefined && references.has(parameter));
  const leading = named.slice(0, last + 1);
  const origin = new URL(url).origin.split(pathSeparator).length;
  const start = segments.findIndex((_, index) => index >= origin && leading.every(({ segment, parameter }, at) => parameter !== undefined || segments[index + at] === segment));
  return start < 0 ? url : segments.map((segment, index) => references.get(leading[index - start]?.parameter ?? "") ?? segment).join(pathSeparator);
}

function shownQuery(query: string, references: References): string {
  return query.split(querySeparator).map((entry) => {
    const name = entry.slice(0, entry.indexOf(queryAssignment));
    const reference = references.get(decodeURIComponent(name));
    return reference === undefined ? entry : name + queryAssignment + reference;
  }).join(querySeparator);
}

export function sealedDisplay(display: Display, path: string, pending: readonly PendingValue[]): Display {
  const [address = "", ...query] = String(display.url).split(queryStart);
  const url = [shownPath(address, path, referencesAt(locations.path, pending)), ...query.map((part) => shownQuery(part, referencesAt(locations.query, pending)))].join(queryStart);
  const body = [...referencesAt(locations.body, pending)].reduce<unknown>((held, [member, reference]) => placed(held, member.split(memberSeparator), reference), display.body);
  return { ...display, url, ...(body === undefined ? {} : { body }) };
}
