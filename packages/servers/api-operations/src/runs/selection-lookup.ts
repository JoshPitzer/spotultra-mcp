import { atIndex, inputReference, memberAt, pathParameter, bindings, readerKinds, typedMatch, type PlanStep } from "../planning/execution-contract.js";
import { KEYS, compareModes, recordMemberPath, type IdentitySource, type JsonValue } from "@spotultra/server-core";
import { duplicatesExplanation } from "./selection-explanation.js";
import { runsConfig } from "./config.js";
import { executionInput } from "./execution-facts.js";
import { copiedMembers } from "./run-facts.js";
import { memberValue, sameRecordKey, type Narrowing } from "./match.js";
import { RunStop } from "./run-errors.js";
import type { SelectionLookupCapability, RunItemView } from "./state.js";
import type { ListRead, OutsideList, ProbeRead } from "./types.js";
import type { RunnerDependencies } from "./runner-types.js";
import type { RunCatalog } from "./execution-catalog.js";
import { Waiting, type RunInputs } from "./execution-inputs.js";
import { RunUnlistedProbe } from "./execution-unlisted-probe.js";
import type { RunTransport } from "./execution-transport.js";
import type { RunLists } from "./execution-lists.js";
import { assemble, type MemberValue } from "./values.js";

const { codes } = runsConfig;
const stops = codes.stop_reasons;

export class RunSelectionLookup {
  private readonly probes: RunUnlistedProbe;

  constructor(private readonly deps: { readonly corpus: Pick<RunnerDependencies["corpus"], "enumValues"> }, private readonly run: SelectionLookupCapability, private readonly catalog: Pick<RunCatalog, "slots" | "listEntry">, private readonly inputs: Pick<RunInputs, "memberValues" | "resolveBinding" | "bound">, private readonly lists: Pick<RunLists, "readList" | "readBase">, transport: Pick<RunTransport, "read">, signal: AbortSignal) {
    this.probes = new RunUnlistedProbe(lists, transport, signal);
  }

  async read(step: PlanStep, source: IdentitySource, item?: RunItemView): Promise<ListRead> {
    let entries: MemberValue[];
    try { entries = this.inputs.memberValues(step.key, item); }
    catch (error) {
      if (error instanceof Waiting) throw new RunStop(stops.lookup_after_write, step.key);
      throw error;
    }
    const values = assemble(entries, await this.catalog.slots(step.operation));
    return this.unique(await this.lists.readList(step.operation, source[KEYS.records], source[KEYS.paging], values, entries), source, step);
  }

  async narrowing(source: IdentitySource): Promise<Map<string, Narrowing>> {
    const narrow = new Map<string, Narrowing>();
    const conditions = this.catalog.listEntry(source[KEYS.operation], source[KEYS.records])?.[KEYS.conditions] ?? [];
    for (const entry of source[KEYS.select_by] ?? []) {
      const meanings = conditions.find((condition) => condition[KEYS.member] === entry[KEYS.member])?.[KEYS.meanings];
      narrow.set(entry[KEYS.member], { values: await this.deps.corpus.enumValues(entry[KEYS.enum_ref]), ...(meanings === undefined ? {} : { meanings }) });
    }
    for (const entry of typedMatch(conditions, source[KEYS.records])) {
      if (narrow.has(entry.member)) continue;
      const condition = conditions.find((candidate) => candidate[KEYS.member] === entry.member)!;
      if (entry.compare !== compareModes.fixed_values) { narrow.set(entry.member, { compare: entry.compare, values: [] }); continue; }
      const enumRef = condition[KEYS.enum_ref];
      narrow.set(entry.member, { values: condition[KEYS.values] ?? (enumRef === undefined ? [] : await this.deps.corpus.enumValues(enumRef)), ...(condition[KEYS.meanings] === undefined ? {} : { meanings: condition[KEYS.meanings] }) });
    }
    return narrow;
  }

  constraints(step: PlanStep, source: IdentitySource, item?: RunItemView): { member: string; value: unknown }[] {
    const consumer = step.serves === undefined ? undefined : executionInput(this.run, step.serves)?.step;
    if (consumer === undefined) return [];
    return (source[KEYS.match] ?? []).map((entry) => {
      const target = executionInput(this.run, inputReference(consumer, entry[KEYS.equals]));
      const value = target === undefined ? undefined : this.inputs.resolveBinding(target, target.binding, item);
      return { member: entry[KEYS.record_member], value: step.at === undefined ? value : atIndex(value, memberAt(entry[KEYS.equals], step.at)) };
    });
  }

  unique(read: ListRead, source: IdentitySource, step: PlanStep): ListRead {
    const stated = this.catalog.listEntry(source[KEYS.operation], source[KEYS.records])?.[KEYS.key];
    const unkeyed = stated === null;
    const copied = unkeyed ? copiedMembers(this.run, step) : [];
    const seen = new Set<string>();
    const kept: unknown[] = [];
    for (const record of read.records) {
      const key = sameRecordKey(record, source, stated, copied);
      if (key !== undefined && seen.has(key)) continue;
      if (key !== undefined) seen.add(key);
      kept.push(record);
    }
    const dropped = read.records.length - kept.length;
    if (dropped === 0) return read;
    this.run.notes.push(duplicatesExplanation(source[KEYS.collection], dropped, unkeyed));
    return { ...read, records: kept, duplicates: dropped };
  }

  async recordValues(step: PlanStep, source: IdentitySource, record: unknown, item?: RunItemView, known?: ReadonlyMap<string, JsonValue | undefined>): Promise<{ readonly entries: MemberValue[]; readonly values: Record<string, unknown> }> {
    const entries: MemberValue[] = [];
    for (const input of this.run.plan.inputs) {
      if (input.step !== step.key) continue;
      const binding = input.binding;
      const value = binding?.kind === bindings.record_member ? this.inputs.bound(record, source[KEYS.records], binding.member, input.ref) : binding?.kind === bindings.context && known?.has(binding.ref) ? known.get(binding.ref) : this.inputs.resolveBinding(input, binding, item);
      if (value !== undefined) entries.push({ member: input.member, value });
    }
    return { entries, values: assemble(entries, await this.catalog.slots(step.operation)) };
  }

  async probe(step: PlanStep, source: IdentitySource, read: ListRead, id: string, item?: RunItemView): Promise<{ readonly record: object; readonly report: OutsideList } | { readonly tried: readonly ProbeRead[] }> {
    const parents = this.inputs.memberValues(step.key, item).filter((entry) => pathParameter(entry.member));
    const tried: ProbeRead[] = [];
    for (const probe of step.if_unlisted ?? []) {
      const entries = [...parents.filter((entry) => entry.member !== probe.input), { member: probe.input, value: id }];
      const attempt = await this.probes.read(probe, source, assemble(entries, await this.catalog.slots(probe.operation)), id);
      if (attempt.record === undefined) { tried.push(attempt.read); continue; }
      const path = recordMemberPath(source[KEYS.records], source[KEYS.identity]) ?? [];
      const record: object = probe.kind === readerKinds.record ? attempt.record as object : path.reduceRight<unknown>((inner, segment) => ({ [segment]: inner }), id) as object;
      const nameMember = source[KEYS.name];
      const named = probe.kind === readerKinds.record && nameMember !== null ? memberValue(record, source[KEYS.records], nameMember) : undefined;
      const report: OutsideList = {
        id, list: source[KEYS.operation], collection: source[KEYS.collection], list_complete: read.complete,
        ...(typeof named === "string" && named.length ? { name: named } : {}), proven_by: attempt.read, tried,
      };
      return { record, report };
    }
    return { tried };
  }
}
