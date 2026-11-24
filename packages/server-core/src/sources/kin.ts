import { catalogConfig } from "../catalog/config.js";
import { digestHex } from "../shared/digest.js";
import { shared } from "../shared/config.js";
import type { JsonObject, JsonValue } from "../shared/json.js";
import { interleave } from "../shared/interleave.js";
import { sourcesConfig } from "./config.js";
import { KEYS, shapeViolations } from "./shape.js";
import { isIdentitySource, isLoaded, type ValueSourceLayer } from "./types.js";

export type KinStatus = "absent" | "available" | "unavailable";

export interface KinList {
  readonly operation: string;
  readonly records: string;
  readonly key: string;
}

export interface KinInput {
  readonly input: string;
  readonly from_records?: string;
  readonly and_own_source?: boolean;
  readonly from_input?: string;
}

export interface KinWhere {
  readonly member: string;
  readonly equals_input: string;
}

export interface KinValue {
  readonly from: JsonValue;
  readonly to: JsonValue;
  readonly evidence: string;
}

export interface KinMember {
  readonly to: string;
  readonly from: string;
  readonly values?: readonly KinValue[];
}

export interface KinWrite {
  readonly operation: string;
  readonly evidence: string;
}

export interface KinReadDocument {
  readonly list: KinList;
  readonly with: KinList;
  readonly inputs?: readonly KinInput[];
  readonly where?: readonly KinWhere[];
  readonly members: readonly KinMember[];
  readonly writes?: readonly KinWrite[];
}

export interface KinRead extends KinReadDocument {
  readonly group: string;
  readonly resource: string;
  readonly unavailable?: string;
}

interface KinGroup {
  readonly id: string;
  readonly resource: string;
  readonly evidence: string;
  readonly reads: readonly KinReadDocument[];
}

interface KinDocument {
  readonly document: string;
  readonly groups: readonly KinGroup[];
}

export interface KinLayer {
  readonly status: KinStatus;
  readonly file: string;
  readonly code?: string;
  readonly reason?: string;
  readonly sha256?: string;
  readonly count: number;
  reads(operation: string, records: string): readonly KinRead[];
}

export interface KinOperation {
  readonly id: string;
  readonly effect: string;
  readonly retired: boolean;
}

export type KinReader = (relativePath: string, maxBytes: number) => Promise<string>;

const { layout, errors, shape } = sourcesConfig;
const reasons = errors.kin.reasons;
const statuses = sourcesConfig.statuses as { readonly [K in KinStatus]: K };
const effects = catalogConfig.effects;
const none: readonly KinRead[] = Object.freeze([]);

function layer(status: KinStatus, extra: Partial<KinLayer> = {}): KinLayer {
  return Object.freeze({ status, file: layout.kin_file, count: 0, reads: () => none, ...extra });
}

function unavailable(reason: string): KinLayer {
  return layer(statuses.unavailable, { code: errors.kin.code, reason });
}

function missing(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === layout.missing_file_code;
}

function within(records: string, member: string): boolean {
  return member.startsWith(records + sourcesConfig.addresses.member_separator);
}

function problems(read: KinReadDocument, operations: ReadonlyMap<string, KinOperation>, sources: ValueSourceLayer, seen: Set<string>, degraded: string[]): string[] {
  const found: string[] = [];
  const add = (parts: readonly string[], values: readonly string[]): void => { found.push(interleave(parts, values)); };
  const list = read[KEYS.list];
  const joined = read[KEYS.with];
  const documents = [list, joined].map((entry) => {
    const operation = operations.get(entry[KEYS.operation]);
    const loaded = sources.operation(entry[KEYS.operation]);
    if (operation === undefined || operation.retired) { add(reasons.operation_unknown, [entry[KEYS.operation]]); return undefined; }
    if (!isLoaded(loaded)) { degraded.push(interleave(reasons.value_source, [entry[KEYS.operation]])); return undefined; }
    if (!(loaded.document[KEYS.lists] ?? []).some((declared) => declared[KEYS.records] === entry[KEYS.records])) add(reasons.list_unknown, [entry[KEYS.records], entry[KEYS.operation]]);
    if (!within(entry[KEYS.records], entry[KEYS.key])) add(reasons.member_outside, [entry[KEYS.key], entry[KEYS.records]]);
    return loaded.document;
  });
  const [primary, other] = documents;
  if (primary === undefined || other === undefined) return found;
  if (operations.get(list[KEYS.operation])?.effect === effects.write || operations.get(joined[KEYS.operation])?.effect === effects.write) add(reasons.list_unknown, [list[KEYS.records], list[KEYS.operation]]);
  const pair = [list[KEYS.operation], list[KEYS.records], joined[KEYS.operation], joined[KEYS.records]].join(shared.paths.separator);
  if (seen.has(pair)) add(reasons.duplicate, [list[KEYS.operation], joined[KEYS.operation]]);
  seen.add(pair);
  const members = read[KEYS.members];
  for (const member of members) {
    if (!within(list[KEYS.records], member[KEYS.to])) add(reasons.member_outside, [member[KEYS.to], list[KEYS.records]]);
    if (!within(joined[KEYS.records], member[KEYS.from])) add(reasons.member_outside, [member[KEYS.from], joined[KEYS.records]]);
  }
  if (!members.some((member) => member[KEYS.to] === list[KEYS.key] && member[KEYS.from] === joined[KEYS.key])) add(reasons.key_unmapped, [list[KEYS.key], list[KEYS.operation]]);
  const inputs = read[KEYS.inputs] ?? [];
  if (inputs.filter((input) => input[KEYS.from_records] !== undefined).length > 1) add(reasons.fan_out, [joined[KEYS.operation]]);
  for (const input of inputs) {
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

export async function loadKin(read: KinReader, operations: readonly KinOperation[], sources: ValueSourceLayer): Promise<KinLayer> {
  const file = layout.kin_file;
  let content: string;
  try { content = await read(file, layout.file_max_bytes); }
  catch (error) { return missing(error) ? layer(statuses.absent) : unavailable(interleave(errors.kin.unreadable, [file])); }
  let value: unknown;
  try { value = JSON.parse(content) as unknown; } catch { return unavailable(interleave(errors.kin.unreadable, [file])); }
  const violations = shapeViolations(value, shape.root_shapes.kin, layout.max_violations_per_file);
  const document = value as KinDocument;
  if (violations.length || document[KEYS.document] !== shape.documents.kin) return unavailable(interleave(errors.kin.shape, [file, violations.join(errors.violations.separator)]));
  if (sources.status === statuses.unavailable) return unavailable(interleave(errors.kin.invalid, [file, sources.reason ?? ""]));
  const byId = new Map(operations.map((operation) => [operation.id, operation]));
  const seen = new Set<string>();
  const entries: KinRead[] = [];
  const invalid: string[] = [];
  const groups = new Set<string>();
  for (const group of document[KEYS.groups]) {
    if (groups.has(group[KEYS.id])) invalid.push(interleave(reasons.duplicate, [group[KEYS.id], group[KEYS.id]]));
    groups.add(group[KEYS.id]);
    for (const entry of group[KEYS.reads]) {
      const degraded: string[] = [];
      invalid.push(...problems(entry, byId, sources, seen, degraded));
      entries.push(Object.freeze({ ...entry, group: group[KEYS.id], resource: group[KEYS.resource], ...(degraded.length ? { unavailable: degraded.join(errors.violations.separator) } : {}) }));
    }
  }
  if (invalid.length) return unavailable(interleave(errors.kin.invalid, [file, invalid.slice(0, layout.max_violations_per_file).join(errors.violations.separator)]));
  const index = new Map<string, KinRead[]>();
  const key = (operation: string, records: string): string => [operation, records].join(shared.paths.separator);
  for (const entry of entries) index.set(key(entry[KEYS.list][KEYS.operation], entry[KEYS.list][KEYS.records]), [...index.get(key(entry[KEYS.list][KEYS.operation], entry[KEYS.list][KEYS.records])) ?? [], entry]);
  return layer(statuses.available, { sha256: digestHex(content), count: entries.length, reads: (operation, records) => index.get(key(operation, records)) ?? none });
}

export function kinLayerView(kin: KinLayer): JsonObject {
  return {
    status: kin.status, file: kin.file,
    ...(kin.code === undefined ? {} : { code: kin.code }),
    ...(kin.reason === undefined ? {} : { reason: kin.reason }),
    ...(kin.status === statuses.available ? { reads: kin.count } : {}),
  };
}
