import { atIndex, inputReference, memberAt, pathParameter, bindings, readerKinds, typedMatch, type PlanStep } from "../planning/execution-contract.js";
import { KEYS, compareModes, recordMemberPath, type IdentitySource } from "@spotultra/server-core";
import { duplicatesExplanation } from "./selection-explanation.js";
import { runsConfig } from "./config.js";
import { executionInput } from "./execution-facts.js";
import { copiedMembers, planStep } from "./run-facts.js";
import { memberValue, sameRecordKey, sentIdentity, type Narrowing } from "./match.js";
import { RunStop } from "./run-errors.js";
import type { SelectionLookupCapability, RunItemView } from "./state.js";
import type { Fits, ListRead, OutsideList, ProbeRead } from "./types.js";
import type { RunnerDependencies } from "./runner-types.js";
import type { RunCatalog } from "./execution-catalog.js";
import { Waiting, type KnownValues, type RunInputs } from "./execution-inputs.js";
import { RunUnlistedProbe } from "./execution-unlisted-probe.js";
import type { RunTransport } from "./execution-transport.js";
import { unitedRead, type RunLists } from "./execution-lists.js";
import { assemble, type MemberValue } from "./values.js";

const { codes } = runsConfig;
const stops = codes.stop_reasons;

export class RunSelectionLookup {
  private readonly probes: RunUnlistedProbe;

  constructor(private readonly deps: { readonly corpus: Pick<RunnerDependencies["corpus"], "enumValues"> }, private readonly run: SelectionLookupCapability, private readonly catalog: Pick<RunCatalog, "slots" | "listEntry">, private readonly inputs: Pick<RunInputs, "memberValues" | "resolveBinding" | "bound">, private readonly lists: Pick<RunLists, "readList" | "readBase">, transport: Pick<RunTransport, "read">, signal: AbortSignal) {
    this.probes = new RunUnlistedProbe(lists, transport, signal);
  }

  async read(step: PlanStep, source: IdentitySource, item?: RunItemView, fits?: Fits): Promise<ListRead> {
    return this.readEntries(step, source, this.entries(step, item), item, undefined, fits);
  }

  async readEntries(step: PlanStep, source: IdentitySource, entries: readonly MemberValue[], item?: RunItemView, known?: KnownValues, fits?: Fits): Promise<ListRead> {
    const searched = this.run.plan.inputs.find((input) => input.step === step.key && input.binding?.kind === bindings.searched);
    const binding = searched?.binding?.kind === bindings.searched ? searched.binding : undefined;
    const search = binding === undefined ? undefined : planStep(this.run, binding.step);
    if (searched === undefined || search?.source === undefined) return this.unique(await this.readWith(step, source, entries), source, step);
    const first = fits === undefined ? undefined : binding?.first_value;
    const firstRead = first === undefined ? undefined : this.unique(await this.readWith(step, source, [...entries, { member: searched.member, value: first }]), source, step);
    if (firstRead !== undefined && (!firstRead.complete || fits?.(firstRead.records))) return firstRead;
    const searchSource = search.source;
    const resolved = new Map([...known ?? [], ...entries.map((entry) => [inputReference(step.key, entry.member), entry.value] as const)]);
    const listed = await this.readEntries(search, searchSource, this.entries(search, item, resolved), item, resolved);
    const each: ListRead[] = firstRead === undefined ? [] : [firstRead];
    for (const record of listed.records) {
      const value = sentIdentity(searchSource, (member) => this.inputs.bound(record, searchSource[KEYS.records], member, search.key));
      if (value !== undefined && value !== null && value !== first) each.push(await this.readWith(step, source, [...entries, { member: searched.member, value }]));
    }
    const united = this.unique(unitedRead([{ ...listed, records: [] }, ...each]), source, step);
    return firstRead === undefined ? united : { ...united, first: firstRead };
  }

  private entries(step: PlanStep, item?: RunItemView, known?: KnownValues): MemberValue[] {
    try { return this.inputs.memberValues(step.key, item, known); }
    catch (error) {
      if (error instanceof Waiting) throw new RunStop(stops.lookup_after_write, step.key);
      throw error;
    }
  }

  private async readWith(step: PlanStep, source: IdentitySource, entries: readonly MemberValue[]): Promise<ListRead> {
    return this.lists.readList(step.operation, source[KEYS.records], source[KEYS.paging], assemble(entries, await this.catalog.slots(step.operation)), entries);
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

  private unique(read: ListRead, source: IdentitySource, step: PlanStep): ListRead {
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

  async recordValues(step: PlanStep, source: IdentitySource, record: unknown, item?: RunItemView, known?: KnownValues): Promise<{ readonly entries: MemberValue[]; readonly values: Record<string, unknown> }> {
    const entries: MemberValue[] = [];
    for (const input of this.run.plan.inputs) {
      if (input.step !== step.key) continue;
      const binding = input.binding;
      const value = binding?.kind === bindings.record_member ? this.inputs.bound(record, source[KEYS.records], binding.member, input.ref) : this.inputs.resolveBinding(input, binding, item, known);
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
