import { catalogConfig } from "../catalog/config.js";
import { shared } from "../shared/config.js";
import type { JsonObject, JsonValue } from "../shared/json.js";
import { interleave } from "../shared/interleave.js";
import { sourcesConfig } from "./config.js";
import { KEYS } from "./shape.js";
import { isIdentitySource, isLoaded, type ValueSourceLayer } from "./types.js";

type KinStatus = "absent" | "available" | "unavailable";

interface KinList {
  readonly operation: string;
  readonly records: string;
  readonly key: string;
}

interface KinInput {
  readonly input: string;
  readonly from_records?: string;
  readonly and_own_source?: boolean;
  readonly from_input?: string;
}

interface KinWhere {
  readonly member: string;
  readonly equals_input: string;
}

interface KinValue {
  readonly from: JsonValue;
  readonly to: JsonValue;
  readonly evidence: string;
}

interface KinMember {
  readonly to: string;
  readonly from: string;
  readonly values?: readonly KinValue[];
}

interface KinWrite {
  readonly operation: string;
  readonly evidence: string;
}

export interface KinDeclaration {
  readonly group: string;
  readonly resource: string;
  readonly evidence: string;
  readonly with: KinList;
  readonly inputs?: readonly KinInput[];
  readonly where?: readonly KinWhere[];
  readonly members: readonly KinMember[];
  readonly writes?: readonly KinWrite[];
}

export interface KinRead extends KinDeclaration {
  readonly list: KinList;
  readonly unavailable?: string;
}

export interface KinLayer {
  readonly status: KinStatus;
  readonly code?: string;
  readonly reason?: string;
  readonly count: number;
  reads(operation: string, records: string): readonly KinRead[];
}

interface KinOperation {
  readonly id: string;
  readonly effect: string;
  readonly retired: boolean;
}

const { layout, errors } = sourcesConfig;
const reasons = errors.kin.reasons;
const statuses = sourcesConfig.statuses as { readonly [K in KinStatus]: K };
const effects = catalogConfig.effects;
const none: readonly KinRead[] = Object.freeze([]);

function layer(status: KinStatus, extra: Partial<KinLayer> = {}): KinLayer {
  return Object.freeze({ status, count: 0, reads: () => none, ...extra });
}

function unavailable(reason: string): KinLayer {
  return layer(statuses.unavailable, { code: errors.kin.code, reason });
}

function within(records: string, member: string): boolean {
  return member.startsWith(records + sourcesConfig.addresses.member_separator);
}

function problems(read: KinRead, operations: ReadonlyMap<string, KinOperation>, sources: ValueSourceLayer, seen: Set<string>, degraded: string[]): string[] {
  const found: string[] = [];
  const add = (parts: readonly string[], values: readonly string[]): void => { found.push(interleave(parts, values)); };
  const list = read[KEYS.list];
  const joined = read[KEYS.with];
  const documents = [list, joined].map((entry) => {
    const operation = operations.get(entry[KEYS.operation]);
    const loaded = sources.operation(entry[KEYS.operation]);
    if (operation === undefined || operation.retired) { add(reasons.operation_unknown, [entry[KEYS.operation]]); return undefined; }
    if (!isLoaded(loaded)) { degraded.push(interleave(reasons.value_source, [entry[KEYS.operation]])); return undefined; }
    const declared = loaded.document[KEYS.lists]?.find((row) => row[KEYS.records] === entry[KEYS.records]);
    if (!declared) add(reasons.list_unknown, [entry[KEYS.records], entry[KEYS.operation]]);
    else if (declared[KEYS.key]?.length !== 1 || declared[KEYS.key]?.[0] !== entry[KEYS.key]) add(reasons.key_invalid, [entry[KEYS.operation]]);
    if (!within(entry[KEYS.records], entry[KEYS.key])) add(reasons.member_outside, [entry[KEYS.key], entry[KEYS.records]]);
    return loaded.document;
  });
  const [primary, other] = documents;
  if (operations.get(list[KEYS.operation])?.effect === effects.write || operations.get(joined[KEYS.operation])?.effect === effects.write) add(reasons.list_unknown, [list[KEYS.records], list[KEYS.operation]]);
  const pair = [list[KEYS.operation], list[KEYS.records], joined[KEYS.operation], joined[KEYS.records]].join(shared.paths.separator);
  if (list.operation === joined.operation || seen.has(pair)) add(reasons.duplicate, [list[KEYS.operation], joined[KEYS.operation]]);
  seen.add(pair);
  const members = read[KEYS.members];
  const mapped = new Set<string>();
  for (const member of members) {
    const to = member[KEYS.to];
    const values = member[KEYS.values];
    if (mapped.has(to) || (values !== undefined && (to === list.key || !values.length ||
        new Set(values.map((value) => value[KEYS.from])).size !== values.length))) add(reasons.mapping_invalid, [to]);
    mapped.add(to);
    if (!within(list[KEYS.records], member[KEYS.to])) add(reasons.member_outside, [member[KEYS.to], list[KEYS.records]]);
    if (!within(joined[KEYS.records], member[KEYS.from])) add(reasons.member_outside, [member[KEYS.from], joined[KEYS.records]]);
  }
  if (!members.some((member) => member[KEYS.to] === list[KEYS.key] && member[KEYS.from] === joined[KEYS.key])) add(reasons.key_unmapped, [list[KEYS.key], list[KEYS.operation]]);
  if (primary === undefined || other === undefined) return found;
  const inputs = read[KEYS.inputs] ?? [];
  if (inputs.filter((input) => input[KEYS.from_records] !== undefined).length > 1) add(reasons.fan_out, [joined[KEYS.operation]]);
  const supplied = new Set<string>();
  for (const input of inputs) {
    if (supplied.has(input[KEYS.input])) add(reasons.mapping_invalid, [input[KEYS.input]]);
    supplied.add(input[KEYS.input]);
    const member = other[KEYS.members].find((candidate) => candidate[KEYS.member] === input[KEYS.input]);
    if (member === undefined) { add(reasons.input_unknown, [input[KEYS.input], joined[KEYS.operation]]); continue; }
    const fromRecords = input[KEYS.from_records];
    const fromInput = input[KEYS.from_input];
    if (fromRecords !== undefined && !within(list[KEYS.records], fromRecords)) add(reasons.member_outside, [fromRecords, list[KEYS.records]]);
    if (fromInput !== undefined && !primary[KEYS.members].some((candidate) => candidate[KEYS.member] === fromInput)) add(reasons.input_unknown, [fromInput, list[KEYS.operation]]);
    if (input[KEYS.and_own_source] === true) {
      const declared = member[KEYS.source];
      const source = isIdentitySource(declared) ? declared : undefined;
      const supplier = source === undefined ? undefined : sources.operation(source[KEYS.operation]);
      const readable = source !== undefined && (source[KEYS.context] ?? []).length === 0 && isLoaded(supplier) && !supplier.document[KEYS.members].some((candidate) => candidate[KEYS.required]) && operations.get(source[KEYS.operation])?.retired === false;
      if (!readable) add(reasons.own_source, [input[KEYS.input], joined[KEYS.operation]]);
    }
  }
  for (const member of other[KEYS.members]) {
    if (member[KEYS.required] && !inputs.some((input) => input[KEYS.input] === member[KEYS.member])) add(reasons.input_unfilled, [member[KEYS.member], joined[KEYS.operation]]);
  }
  for (const condition of read[KEYS.where] ?? []) {
    if (!within(joined[KEYS.records], condition[KEYS.member])) add(reasons.member_outside, [condition[KEYS.member], joined[KEYS.records]]);
    if (!primary[KEYS.members].some((candidate) => candidate[KEYS.member] === condition[KEYS.equals_input])) add(reasons.input_unknown, [condition[KEYS.equals_input], list[KEYS.operation]]);
  }
  for (const write of read[KEYS.writes] ?? []) {
    const operation = operations.get(write[KEYS.operation]);
    const consumes = sources.operation(write[KEYS.operation]);
    const reads = isLoaded(consumes) && consumes.document[KEYS.members].some((member) => {
      const source = member[KEYS.source];
      return isIdentitySource(source) && source[KEYS.operation] === list[KEYS.operation] && source[KEYS.records] === list[KEYS.records];
    });
    if (operation === undefined || operation.retired || operation.effect !== effects.write || !reads) add(reasons.write_unknown, [write[KEYS.operation]]);
  }
  return found;
}

export function loadKin(operations: readonly KinOperation[], sources: ValueSourceLayer): KinLayer {
  const byId = new Map(operations.map((operation) => [operation.id, operation]));
  const seen = new Set<string>();
  const entries: KinRead[] = [];
  const invalid = sources.failures.filter((failure) => failure.invalidInKind).map((failure) => failure.problem);
  const groups = new Map<string, string>();
  for (const operation of operations) {
    if (operation.retired) continue;
    const source = sources.operation(operation.id);
    if (!isLoaded(source)) continue;
    for (const owner of source.document[KEYS.lists] ?? []) {
      const declarations = owner[KEYS.in_kind];
      if (declarations === undefined) continue;
      const keys = owner[KEYS.key];
      if (!declarations.length || keys?.length !== 1) {
        invalid.push(interleave(reasons.key_invalid, [operation.id]));
        continue;
      }
      const list = { operation: operation.id, records: owner[KEYS.records], key: keys[0]! };
      for (const declaration of declarations) {
        const group = declaration[KEYS.group];
        const resource = declaration[KEYS.resource];
        if (!group.trim() || !resource.trim() || !declaration[KEYS.evidence].trim() ||
            (groups.has(group) && groups.get(group) !== resource)) invalid.push(interleave(reasons.group_invalid, [group]));
        groups.set(group, resource);
        const degraded: string[] = [];
        const entry = { ...declaration, list };
        invalid.push(...problems(entry, byId, sources, seen, degraded));
        entries.push(Object.freeze({ ...entry, ...(degraded.length ? { unavailable: degraded.join(errors.violations.separator) } : {}) }));
      }
    }
  }
  if (invalid.length) return unavailable(interleave(errors.kin.invalid, [invalid.slice(0, layout.max_violations_per_file).join(errors.violations.separator)]));
  if (!entries.length) return layer(statuses.absent);
  const index = new Map<string, KinRead[]>();
  const key = (operation: string, records: string): string => [operation, records].join(shared.paths.separator);
  for (const entry of entries) index.set(key(entry[KEYS.list][KEYS.operation], entry[KEYS.list][KEYS.records]), [...index.get(key(entry[KEYS.list][KEYS.operation], entry[KEYS.list][KEYS.records])) ?? [], entry]);
  return layer(statuses.available, { count: entries.length, reads: (operation, records) => index.get(key(operation, records)) ?? none });
}

export function kinLayerView(kin: KinLayer): JsonObject {
  return {
    status: kin.status,
    ...(kin.code === undefined ? {} : { code: kin.code }),
    ...(kin.reason === undefined ? {} : { reason: kin.reason }),
    ...(kin.status === statuses.available ? { reads: kin.count } : {}),
  };
}
