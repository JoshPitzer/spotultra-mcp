import { KEYS, isObject, readPath, recordMemberPath, sourcesConfig, type JsonValue, type ListEntry } from "@spotultra/server-core";
import type { PlanInput } from "../planning/execution-contract.js";
import { runsConfig } from "./config.js";
import type { MemberValue } from "./values.js";

const { addresses } = sourcesConfig;
const stated: readonly string[] = runsConfig.codes.stated_bindings;

export interface RestatedMember {
  readonly path: readonly string[];
  readonly value: unknown;
}

function scalar(value: unknown): boolean {
  return typeof value === "string" || typeof value === "number";
}

export function restatedMembers(list: ListEntry, inputs: readonly PlanInput[], entries: readonly MemberValue[], identity: JsonValue | undefined): readonly RestatedMember[] {
  return (list[KEYS.restates] ?? []).flatMap((restated) => {
    const sent = entries.find((entry) => entry.member === restated[KEYS.input]);
    const path = recordMemberPath(list[KEYS.records], restated[KEYS.member]);
    if (sent === undefined || !scalar(sent.value) || path === undefined || path.some((segment) => segment.endsWith(addresses.array_marker))) return [];
    const kind = inputs.find((input) => input.member === restated[KEYS.input])?.binding?.kind;
    return sent.value === identity || kind !== undefined && stated.includes(kind) ? [{ path, value: sent.value }] : [];
  });
}

function without(record: Readonly<Record<string, unknown>>, path: readonly string[]): Record<string, unknown> {
  const [head, ...rest] = path;
  const { [head!]: held, ...others } = record;
  return rest.length === 0 || !isObject(held) ? others : { ...others, [head!]: without(held, rest) };
}

export function withoutRestated(record: unknown, restated: readonly RestatedMember[]): unknown {
  if (!isObject(record)) return record;
  const met = restated.filter((member) => readPath(record, member.path) === member.value);
  return met.length === 0 ? record : met.reduce<Record<string, unknown>>((view, member) => without(view, member.path), record);
}
