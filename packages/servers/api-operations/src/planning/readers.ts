import { isIdentitySource, isLoaded, pattern, sourcesConfig, type LoadedValueSource, type Paging, type ValueSourceFailure } from "@spotultra/server-core";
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
    if (operation.effect !== effects.read || operation.retired !== undefined && operation.retired !== false) continue;
    const loaded = valueSource(operation.id);
    if (!isLoaded(loaded)) continue;
    const own = segments(operation.path);
    const members = loaded.document.members;
    const extra = members.some((member) => member.required && !member.member.startsWith(prefix) && member.kind !== valueKinds.runtime);
    if (extra) continue;
    for (const member of members) {
      const source = member.source;
      if (member.kind !== valueKinds.identity || !member.member.startsWith(prefix) || !isIdentitySource(source)) continue;
      const name = member.member.slice(prefix.length);
      const collection = segments(source.collection);
      const head = [...collection, settings.placeholder_open + name + settings.placeholder_close];
      if (own.length < head.length || head.some((segment, at) => own[at] !== segment)) continue;
      const known = new Set(collection.map((segment) => parameter.exec(segment)?.[1]).filter((value): value is string => value !== undefined));
      const others = members.filter((entry) => entry !== member && entry.member.startsWith(prefix)).map((entry) => entry.member.slice(prefix.length));
      if (others.some((other) => !known.has(other))) continue;
      const rest = own.slice(head.length);
      let reader: ParentReader | undefined;
      if (rest.length === 0) {
        if (operation.method.toUpperCase() === settings.record_method) reader = { operation: operation.id, input: member.member, kind: readerKinds.record };
      } else if (rest.every((segment) => !parameter.test(segment))) {
        const list = loaded.document.lists?.[0];
        if (list !== undefined) reader = { operation: operation.id, input: member.member, kind: readerKinds.list, records: list.records, paging: list.paging as Paging };
      }
      if (reader === undefined) continue;
      const bucket = index.get(key(source.operation, source.records)) ?? [];
      bucket.push(reader);
      index.set(key(source.operation, source.records), bucket);
    }
  }
  for (const bucket of index.values()) bucket.sort((left, right) => rank(left.kind) - rank(right.kind) || left.operation.localeCompare(right.operation, undefined, { numeric: settings.numeric_collation }));
  const readers: ParentReaders["readers"] = (source) => index.get(key(source.operation, source.records)) ?? [];
  return Object.freeze({ readers });
}
