import { KEYS, isIdentitySource, isLoaded, pattern, requestAddress, sourcesConfig, type LoadedValueSource, type Paging, type ValueSourceFailure } from "@spotultra/server-core";
import { effects, readerKinds, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import type { ParentReader, ReaderKind } from "./types.js";

const settings = planningConfig.readers;
const parameter = pattern(settings.parameter_segment);
const prefix = settings.path_section + sourcesConfig.addresses.separator;

export interface ReaderOperation {
  readonly id: string;
  readonly path: string;
  readonly method: string;
  readonly effect: "read" | "write";
  readonly retired?: unknown;
  readonly deprecated?: unknown;
}

export interface ParentReaders {
  readers(source: { readonly operation: string; readonly records: string }): readonly ParentReader[];
}

function segments(path: string): string[] {
  return path.split(settings.path_separator).filter((segment) => segment.length > 0);
}

function key(operation: string, records: string): string {
  return JSON.stringify([operation, records]);
}

function rank(kind: ReaderKind): number {
  return settings.order.indexOf(kind);
}

export function parentReaders(operations: readonly ReaderOperation[], valueSource: (id: string) => LoadedValueSource | ValueSourceFailure | undefined): ParentReaders {
  const index = new Map<string, ParentReader[]>();
  for (const operation of operations) {
    if (operation.effect !== effects.read || operation.retired !== undefined && operation.retired !== false || operation.deprecated !== undefined) continue;
    const loaded = valueSource(operation.id);
    if (!isLoaded(loaded)) continue;
    const own = segments(operation.path);
    const members = loaded.document[KEYS.members];
    const extra = members.some((member) => member[KEYS.required] && !member[KEYS.member].startsWith(prefix) && member[KEYS.kind] !== valueKinds.runtime);
    if (extra) continue;
    for (const member of members) {
      const source = member[KEYS.source];
      if (member[KEYS.kind] !== valueKinds.identity || !member[KEYS.member].startsWith(prefix) || !isIdentitySource(source)) continue;
      const name = member[KEYS.member].slice(prefix.length);
      const collection = segments(source[KEYS.collection]);
      const head = [...collection, settings.placeholder_open + name + settings.placeholder_close];
      if (own.length < head.length || head.some((segment, at) => own[at] !== segment)) continue;
      const known = new Set(collection.map((segment) => parameter.exec(segment)?.[1]).filter((value): value is string => value !== undefined));
      const others = members.filter((entry) => entry !== member && entry[KEYS.member].startsWith(prefix)).map((entry) => entry[KEYS.member].slice(prefix.length));
      if (others.some((other) => !known.has(other))) continue;
      const rest = own.slice(head.length);
      let reader: ParentReader | undefined;
      if (rest.length === 0) {
        if (operation.method.toUpperCase() === settings.record_method) reader = { operation: operation.id, input: member[KEYS.member], kind: readerKinds.record };
      } else if (rest.every((segment) => !parameter.test(segment))) {
        const list = loaded.document[KEYS.lists]?.[0];
        if (list !== undefined) reader = { operation: operation.id, input: member[KEYS.member], kind: readerKinds.list, records: list[KEYS.records], paging: list[KEYS.paging] as Paging };
      }
      if (reader === undefined) continue;
      const bucket = index.get(key(source[KEYS.operation], source[KEYS.records])) ?? [];
      bucket.push(reader);
      index.set(key(source[KEYS.operation], source[KEYS.records]), bucket);
    }
  }
  for (const bucket of index.values()) bucket.sort((left, right) => rank(left.kind) - rank(right.kind) || left.operation.localeCompare(right.operation, undefined, { numeric: settings.numeric_collation }));
  const readers: ParentReaders["readers"] = (source) => index.get(key(source[KEYS.operation], source[KEYS.records])) ?? [];
  return Object.freeze({ readers });
}

export function pathParameter(member: string): boolean {
  return requestAddress(member)?.section === settings.path_section;
}

export function parentPathParameter(path: string, member: string): boolean {
  const address = requestAddress(member);
  if (address === undefined || member.slice(0, member.indexOf(sourcesConfig.addresses.separator)) !== settings.path_section) return false;
  const segments = path.split(settings.path_separator);
  const at = segments.indexOf(settings.placeholder_open + address.path + settings.placeholder_close);
  const parameter = pattern(settings.parameter_segment);
  return at >= 0 && segments.slice(at + 1).some((segment) => parameter.test(segment));
}
