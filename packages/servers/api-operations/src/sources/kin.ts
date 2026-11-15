import { digestHex } from "../shared/digest.js";
import { shared } from "../shared/config.js";
import type { JsonObject, JsonValue } from "../shared/json.js";
import { sourcesConfig } from "./config.js";
import { interleave, shapeViolations } from "./shape.js";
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
  readonly schema_version: string;
  readonly document: string;
  readonly groups: readonly KinGroup[];
}

export interface KinLayer {
  readonly status: KinStatus;
  readonly file: string;
  readonly code?: string;
  readonly reason?: string;
  readonly schema_version?: string;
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
const none: readonly KinRead[] = Object.freeze([]);

function layer(status: KinStatus, extra: Partial<KinLayer> = {}): KinLayer {
  return Object.freeze({ status, file: layout.kin_file, count: 0, reads: () => none, ...extra });
}

function unavailable(reason: string): KinLayer {
  return layer("unavailable", { code: errors.kin.code, reason });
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
  const documents = [read.list, read.with].map((entry) => {
    const operation = operations.get(entry.operation);
    const loaded = sources.operation(entry.operation);
    if (operation === undefined || operation.retired) { add(reasons.operation_unknown, [entry.operation]); return undefined; }
    if (!isLoaded(loaded)) { degraded.push(interleave(reasons.value_source, [entry.operation])); return undefined; }
    if (!(loaded.document.lists ?? []).some((list) => list.records === entry.records)) add(reasons.list_unknown, [entry.records, entry.operation]);
    if (!within(entry.records, entry.key)) add(reasons.member_outside, [entry.key, entry.records]);
    return loaded.document;
  });
  const [primary, other] = documents;
  if (primary === undefined || other === undefined) return found;
  if (operations.get(read.list.operation)?.effect === "write" || operations.get(read.with.operation)?.effect === "write") add(reasons.list_unknown, [read.list.records, read.list.operation]);
  const pair = [read.list.operation, read.list.records, read.with.operation, read.with.records].join(shared.paths.separator);
  if (seen.has(pair)) add(reasons.duplicate, [read.list.operation, read.with.operation]);
  seen.add(pair);
  for (const member of read.members) {
    if (!within(read.list.records, member.to)) add(reasons.member_outside, [member.to, read.list.records]);
    if (!within(read.with.records, member.from)) add(reasons.member_outside, [member.from, read.with.records]);
  }
  if (!read.members.some((member) => member.to === read.list.key && member.from === read.with.key)) add(reasons.key_unmapped, [read.list.key, read.list.operation]);
  const inputs = read.inputs ?? [];
  if (inputs.filter((input) => input.from_records !== undefined).length > 1) add(reasons.fan_out, [read.with.operation]);
  for (const input of inputs) {
    const member = other.members.find((candidate) => candidate.member === input.input);
    if (member === undefined) { add(reasons.input_unknown, [input.input, read.with.operation]); continue; }
    if (input.from_records !== undefined && !within(read.list.records, input.from_records)) add(reasons.member_outside, [input.from_records, read.list.records]);
    if (input.from_input !== undefined && !primary.members.some((candidate) => candidate.member === input.from_input)) add(reasons.input_unknown, [input.from_input, read.list.operation]);
    if (input.and_own_source === true) {
      const source = isIdentitySource(member.source) ? member.source : undefined;
      const supplier = source === undefined ? undefined : sources.operation(source.operation);
      const readable = source !== undefined && (source.context ?? []).length === 0 && isLoaded(supplier) && !supplier.document.members.some((candidate) => candidate.required) && operations.get(source.operation)?.retired === false;
      if (!readable) add(reasons.own_source, [input.input, read.with.operation]);
    }
  }
  for (const member of other.members) {
    if (member.required && !inputs.some((input) => input.input === member.member)) add(reasons.input_unfilled, [member.member, read.with.operation]);
  }
  for (const condition of read.where ?? []) {
    if (!within(read.with.records, condition.member)) add(reasons.member_outside, [condition.member, read.with.records]);
    if (!primary.members.some((candidate) => candidate.member === condition.equals_input)) add(reasons.input_unknown, [condition.equals_input, read.list.operation]);
  }
  for (const write of read.writes ?? []) {
    const operation = operations.get(write.operation);
    const consumes = sources.operation(write.operation);
    const reads = isLoaded(consumes) && consumes.document.members.some((member) => isIdentitySource(member.source) && member.source.operation === read.list.operation && member.source.records === read.list.records);
    if (operation === undefined || operation.retired || operation.effect !== "write" || !reads) add(reasons.write_unknown, [write.operation]);
  }
  return found;
}

export async function loadKin(read: KinReader, operations: readonly KinOperation[], sources: ValueSourceLayer): Promise<KinLayer> {
  const file = layout.kin_file;
  let content: string;
  try { content = await read(file, layout.file_max_bytes); }
  catch (error) { return missing(error) ? layer("absent") : unavailable(interleave(errors.kin.unreadable, [file])); }
  let value: unknown;
  try { value = JSON.parse(content) as unknown; } catch { return unavailable(interleave(errors.kin.unreadable, [file])); }
  const version = (value as { readonly schema_version?: unknown } | null)?.schema_version;
  if (typeof version !== "string" || !shape.kin_versions.includes(version)) {
    return unavailable(interleave(errors.kin.schema_unsupported, [JSON.stringify(version) ?? String(version), shape.kin_versions.join(errors.violations.list_separator)]));
  }
  const violations = shapeViolations(value, shape.root_shapes.kin, layout.max_violations_per_file);
  const document = value as KinDocument;
  if (violations.length || document.document !== shape.documents.kin) return unavailable(interleave(errors.kin.shape, [file, violations.join(errors.violations.separator)]));
  if (sources.status === "unavailable") return unavailable(interleave(errors.kin.invalid, [file, sources.reason ?? ""]));
  const byId = new Map(operations.map((operation) => [operation.id, operation]));
  const seen = new Set<string>();
  const entries: KinRead[] = [];
  const invalid: string[] = [];
  const groups = new Set<string>();
  for (const group of document.groups) {
    if (groups.has(group.id)) invalid.push(interleave(reasons.duplicate, [group.id, group.id]));
    groups.add(group.id);
    for (const entry of group.reads) {
      const degraded: string[] = [];
      invalid.push(...problems(entry, byId, sources, seen, degraded));
      entries.push(Object.freeze({ ...entry, group: group.id, resource: group.resource, ...(degraded.length ? { unavailable: degraded.join(errors.violations.separator) } : {}) }));
    }
  }
  if (invalid.length) return unavailable(interleave(errors.kin.invalid, [file, invalid.slice(0, layout.max_violations_per_file).join(errors.violations.separator)]));
  const index = new Map<string, KinRead[]>();
  const key = (operation: string, records: string): string => [operation, records].join(shared.paths.separator);
  for (const entry of entries) index.set(key(entry.list.operation, entry.list.records), [...index.get(key(entry.list.operation, entry.list.records)) ?? [], entry]);
  return layer("available", { schema_version: version, sha256: digestHex(content), count: entries.length, reads: (operation, records) => index.get(key(operation, records)) ?? none });
}

export function kinLayerView(kin: KinLayer): JsonObject {
  return {
    status: kin.status, file: kin.file,
    ...(kin.code === undefined ? {} : { code: kin.code }),
    ...(kin.reason === undefined ? {} : { reason: kin.reason }),
    ...(kin.schema_version === undefined ? {} : { schema_version: kin.schema_version }),
    ...(kin.status === "available" ? { reads: kin.count } : {}),
  };
}
