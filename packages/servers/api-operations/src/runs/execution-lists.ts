import type { ListsCapability } from "./state.js";
import { addressParts, canonicalJson, KEYS, executionConfig, interleave, isIdentitySource, headerValue, isLoaded, isObject, lifecycleConfig, memberName, queryMember, recordMemberPath, repeatedContinuation, returnedValue, sourcesConfig, type InvocationOutcome, type JsonValue, type KinRead, type Paging, type ReadStop } from "@spotultra/server-core";
import { recordOrigin } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import { pagingModes } from "./codes.js";
import { runsConfig } from "./config.js";
import { ListPages, besideRecords } from "./list-pages.js";
import { equalValue, memberValue, presentKey, recordsOf } from "./match.js";
import type { KinFailure, KinReport, ListRead, OffsetReadProgress } from "./types.js";
import { assemble, type MemberValue } from "./values.js";
import type { RunnerDependencies } from "./runner-types.js";
import type { RunCatalog } from "./execution-catalog.js";
import type { RunTransport } from "./execution-transport.js";
import { executionTracksRecordSelection } from "./execution-facts.js";
import { executionWorkBudget } from "./execution-interruption.js";
import { executionFailure, statedCode } from "./execution-failures.js";

const { codes, limits, texts } = runsConfig;

const stops = codes.stop_reasons;
const lifecycleErrors = lifecycleConfig.errors;
const lifecycleStops = lifecycleConfig.stopReasons;
const invoked = executionConfig.invoke.statuses;

function filled(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

export function unitedRead(reads: readonly ListRead[]): ListRead {
  const kin = reads.flatMap((entry) => entry.in_kind ?? []);
  const incomplete = reads.filter((entry) => !entry.complete);
  const stop = incomplete.find((entry) => entry.stop !== undefined)?.stop;
  return {
    records: reads.flatMap((entry) => entry.records), complete: !incomplete.length, first_page_only: incomplete.length > 0 && incomplete.every((entry) => entry.first_page_only),
    pages: reads.reduce((count, entry) => count + entry.pages, 0), ...(kin.length ? { in_kind: kin } : {}), ...(stop === undefined ? {} : { stop }),
  };
}

export function firstFitting(read: ListRead, fitting: (records: readonly unknown[]) => readonly unknown[]): { readonly read: ListRead; readonly fits: readonly unknown[] } {
  const first = read.first === undefined ? [] : fitting(read.first.records);
  return read.first !== undefined && first.length ? { read: read.first, fits: first } : { read, fits: fitting(read.records) };
}

function headerContinuation(paging: Paging): { readonly address: string; readonly member: string } | undefined {
  const token = paging[KEYS.token];
  const query = paging[KEYS.token_query_parameter];
  return token !== undefined && query !== undefined && addressParts(token).section === sourcesConfig.addresses.header_section ? { address: token, member: queryMember(query) } : undefined;
}

function readKey(operation: string, records: string, values: Readonly<Record<string, unknown>>): string {
  return canonicalJson([operation, records, values]);
}

function readOperation(key: string): string {
  const [operation] = JSON.parse(key) as readonly [string, string, Readonly<Record<string, unknown>>];
  return operation;
}

type KinReportBuilder = { -readonly [K in keyof KinReport]: K extends "failures" ? KinFailure[] : KinReport[K] };

export class RunLists {
  constructor(private readonly deps: Pick<RunnerDependencies, "corpus" | "disk">, private readonly run: ListsCapability, private readonly signal: AbortSignal, private readonly catalog: Pick<RunCatalog, "form" | "listEntry" | "lists" | "slots">, private readonly transport: Pick<RunTransport, "read">) {}

  forget(operation: string): void {
    for (const kept of [this.run.reads, this.run.unions]) for (const key of [...kept.keys()]) if (readOperation(key) === operation) kept.delete(key);
  }

  private mapRecord(record: unknown, join: KinRead): { readonly record: Record<string, unknown>; readonly unsupplied: readonly string[] } {
    const output: Record<string, unknown> = {};
    const unsupplied: string[] = [];
    for (const member of join[KEYS.members]) {
      let value = memberValue(record, join[KEYS.with][KEYS.records], member[KEYS.from]);
      if (value === undefined || value === null) continue;
      const mappings = member[KEYS.values];
      if (mappings !== undefined) {
        const mapped = mappings.find((entry) => entry[KEYS.from] === value);
        if (mapped === undefined) { unsupplied.push(member[KEYS.to]); continue; }
        value = mapped[KEYS.to];
      }
      const path = recordMemberPath(join[KEYS.list][KEYS.records], member[KEYS.to]);
      if (path === undefined || path.length === 0) continue;
      let target = output;
      for (const segment of path.slice(0, -1)) {
        const next = target[segment];
        target = isObject(next) ? next as Record<string, unknown> : (target[segment] = {}) as Record<string, unknown>;
      }
      target[path.at(-1)!] = value;
    }
    return { record: output, unsupplied };
  }

  private recordKinFailure(report: KinReportBuilder, key: string, failure: KinFailure): void {
    const { operation, input, value, status, http_status } = failure;
    this.run.kinFailures.set(key, failure);
    report.failures.push(failure);
    this.run.notes.push(interleave(texts.in_kind_failed, [operation, input === undefined ? "" : memberName(input), value === undefined ? "" : String(value), status, String(http_status ?? texts.unknown_status)]));
  }

  private async kinBase(report: KinReportBuilder, operation: string, records: string, paging: Paging, combo: readonly MemberValue[], input?: string, value?: unknown): Promise<ListRead | "refused" | undefined> {
    executionWorkBudget(this.signal);
    const values = assemble(combo, await this.catalog.slots(operation));
    const key = canonicalJson([operation, values]);
    const known = this.run.kinFailures.get(key);
    if (known !== undefined) { report.failures.push(known); return known.status === invoked.refused ? "refused" : undefined; }
    try { return await this.readBase(operation, records, paging, values); }
    catch (error) {
      const composing = error instanceof RunStop && error.reason === stops.compose_refused && !this.signal.aborted;
      const outcome = error instanceof RunStop ? error.outcome : undefined;
      if (composing) {
        const failure: KinFailure = { operation, status: stops.compose_refused, ...(input === undefined ? {} : { input }), ...(value === undefined ? {} : { value: value as JsonValue }) };
        this.recordKinFailure(report, key, failure);
        return undefined;
      }
      if (outcome === undefined || this.signal.aborted) throw error;
      if (outcome.status !== invoked.failed && outcome.status !== invoked.refused) throw new RunStop(outcome.status, interleave(texts.in_kind_stopped, [operation, input === undefined ? "" : memberName(input), value === undefined ? "" : String(value)]) + (error as RunStop).detail, undefined, outcome);
      const code = statedCode(outcome.error);
      const failure: KinFailure = {
        operation, status: outcome.status,
        ...(input === undefined ? {} : { input }), ...(value === undefined ? {} : { value: value as JsonValue }),
        ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }), ...(code === undefined ? {} : { code }),
      };
      this.recordKinFailure(report, key, failure);
      return outcome.status === invoked.refused ? "refused" : undefined;
    }
  }

  private async joinRead(join: KinRead, base: ListRead, merged: unknown[], entries: readonly MemberValue[]): Promise<KinReport> {
    const report: KinReportBuilder = { group: join.group, operation: join[KEYS.with][KEYS.operation], reads: 0, matched: 0, added: 0, differing: 0, skipped: 0, unmapped: 0, incomplete: false, failures: [] };
    if (join.unavailable !== undefined) { report.unavailable = join.unavailable; return report; }
    const loaded = this.deps.corpus.valueSource(join[KEYS.with][KEYS.operation]);
    const paging = this.catalog.listEntry(join[KEYS.with][KEYS.operation], join[KEYS.with][KEYS.records])?.[KEYS.paging];
    if (!isLoaded(loaded) || paging === undefined) return report;
    const fixed: MemberValue[] = [];
    const fan = (join[KEYS.inputs] ?? []).find((input) => input[KEYS.from_records] !== undefined);
    for (const input of join[KEYS.inputs] ?? []) {
      if (input[KEYS.from_input] === undefined) continue;
      const value = entries.find((entry) => entry.member === input[KEYS.from_input])?.value;
      if (value !== undefined) fixed.push({ member: input[KEYS.input], value });
    }
    const parents = new Map<string, unknown>();
    const fromRecords = fan?.[KEYS.from_records];
    if (fan !== undefined && fromRecords !== undefined) {
      const keep = (value: unknown): void => { const key = presentKey(value); if (key !== undefined && !parents.has(key)) parents.set(key, value); };
      for (const record of base.records) keep(memberValue(record, join[KEYS.list][KEYS.records], fromRecords));
      const source = fan[KEYS.and_own_source] === true ? loaded.document[KEYS.members].find((member) => member[KEYS.member] === fan[KEYS.input])?.[KEYS.source] : undefined;
      if (isIdentitySource(source)) {
        const own = await this.kinBase(report, source[KEYS.operation], source[KEYS.records], source[KEYS.paging], []);
        if (own !== undefined && own !== "refused") for (const record of own.records) keep(memberValue(record, source[KEYS.records], source[KEYS.identity]));
      }
    }
    const index = new Map<string, unknown>();
    for (const record of merged) { const key = presentKey(memberValue(record, join[KEYS.list][KEYS.records], join[KEYS.list][KEYS.key])); if (key !== undefined) index.set(key, record); }
    const members = new Set(join[KEYS.members].map((member) => member[KEYS.to]));
    const writes = (join[KEYS.writes] ?? []).map((write) => write[KEYS.operation]);
    const matched = new Set<string>();
    let remaining = fan === undefined ? 1 : parents.size;
    for (const value of fan === undefined ? [undefined] : parents.values()) {
      remaining -= 1;
      const inputs = fan === undefined ? fixed : [...fixed, { member: fan[KEYS.input], value }];
      const read = await this.kinBase(report, join[KEYS.with][KEYS.operation], join[KEYS.with][KEYS.records], paging, inputs, fan?.[KEYS.input], value);
      if (read === "refused") { report.skipped = remaining; break; }
      if (read === undefined) continue;
      report.reads += 1;
      if (!read.complete) report.incomplete = true;
      for (const record of read.records) {
        if (!(join[KEYS.where] ?? []).every((condition) => equalValue(memberValue(record, join[KEYS.with][KEYS.records], condition[KEYS.member]), entries.find((entry) => entry.member === condition[KEYS.equals_input])?.value))) continue;
        const key = presentKey(memberValue(record, join[KEYS.with][KEYS.records], join[KEYS.with][KEYS.key]));
        if (key === undefined) continue;
        const mapped = this.mapRecord(record, join);
        const existing = index.get(key);
        if (existing !== undefined) {
          if (recordOrigin(this.run, existing) !== undefined || matched.has(key)) continue;
          matched.add(key);
          report.matched += 1;
          if (join[KEYS.members].some((member) => { const left = memberValue(existing, join[KEYS.list][KEYS.records], member[KEYS.to]); const right = memberValue(mapped.record, join[KEYS.list][KEYS.records], member[KEYS.to]); return left !== undefined && left !== null && right !== undefined && !equalValue(left, right); })) report.differing += 1;
          continue;
        }
        this.run.origins.set(mapped.record, { group: join.group, operation: join[KEYS.with][KEYS.operation], key: memberValue(record, join[KEYS.with][KEYS.records], join[KEYS.with][KEYS.key]) as JsonValue, record, members: mapped.unsupplied.length ? new Set([...members].filter((member) => !mapped.unsupplied.includes(member))) : members, writes });
        index.set(key, mapped.record);
        merged.push(mapped.record);
        report.added += 1;
        if (mapped.unsupplied.length) report.unmapped += 1;
      }
    }
    return report;
  }

  async readList(operation: string, records: string, paging: Paging, values: Record<string, unknown>, entries: readonly MemberValue[]): Promise<ListRead> {
    const base = await this.readBase(operation, records, paging, values);
    const joins = this.deps.corpus.kin.reads(operation, records);
    if (!joins.length) return base;
    const key = readKey(operation, records, values);
    const held = this.run.unions.get(key);
    if (held !== undefined) return held;
    const merged = [...base.records];
    const reports: KinReport[] = [];
    for (const join of joins) reports.push(await this.joinRead(join, base, merged, entries));
    const union: ListRead = { records: merged, complete: base.complete, first_page_only: base.first_page_only, pages: base.pages, in_kind: reports };
    this.run.unions.set(key, union);
    return union;
  }

  held(operation: string, records: string, values: Readonly<Record<string, unknown>>): ListRead | undefined {
    return this.run.reads.get(readKey(operation, records, values));
  }

  private besideLists(operation: string, records: string, paging: Paging): readonly string[] {
    const paged = canonicalJson(paging);
    const others = this.catalog.lists(operation).filter((list) => canonicalJson(list[KEYS.paging]) === paged).map((list) => list[KEYS.records]);
    return [...new Set([records, ...others])];
  }

  private async keep(operation: string, records: string, values: Readonly<Record<string, unknown>>, read: ListRead): Promise<ListRead> {
    const key = readKey(operation, records, values);
    await this.deps.disk?.read(this.run.id, { key, read });
    this.run.reads.set(key, read);
    return read;
  }

  async readBase(operation: string, records: string, paging: Paging, values: Record<string, unknown>): Promise<ListRead> {
    const cached = this.held(operation, records, values);
    if (cached !== undefined) return cached;
    const top = paging[KEYS.top];
    const skip = paging[KEYS.skip];
    if (paging[KEYS.by] === pagingModes.offset && top !== undefined && skip !== undefined) {
      const size = paging[KEYS.page_size] ?? limits.offset_page_size;
      const zeroRefused = (await this.catalog.form(operation)).violations(skip, 0).length > 0;
      const key = readKey(operation, records, values);
      const saved = executionTracksRecordSelection(this.run) ? this.run.offsetReads ??= new Map() : undefined;
      const progress: OffsetReadProgress = saved?.get(key) ?? { records: [], skip: 0, pages: 0 };
      saved?.set(key, progress);
      for (;;) {
        if (saved !== undefined) executionWorkBudget(this.signal);
        const pageValues: MemberValue[] = progress.skip === 0 && zeroRefused ? [{ member: top, value: size }] : [{ member: top, value: size }, { member: skip, value: progress.skip }];
        const outcome = await this.transport.read(operation, { ...values, ...assemble(pageValues, await this.catalog.slots(operation)) }, false);
        if (outcome.status !== invoked.completed) throw executionFailure(operation, outcome);
        if (outcome.http_status !== undefined) progress.status = outcome.http_status;
        const page = recordsOf(outcome.body, records) ?? [];
        const found = progress.beside === undefined ? besideRecords(outcome.body, [records]) : undefined;
        if (found !== undefined) progress.beside = found;
        for (const record of page) progress.records.push(record);
        progress.pages += 1;
        if (page.length < size) break;
        progress.skip += page.length;
      }
      saved?.delete(key);
      return this.keep(operation, records, values, { records: progress.records, complete: true, first_page_only: false, pages: progress.pages, ...(progress.status === undefined ? {} : { http_status: progress.status }), ...(progress.beside === undefined ? {} : { beside: progress.beside }) });
    }
    const continued = headerContinuation(paging);
    const read = (token: unknown): Promise<InvocationOutcome> => token === undefined || continued === undefined ? this.transport.read(operation, values, false) : this.catalog.slots(operation).then((slots) => this.transport.read(operation, { ...values, ...assemble([{ member: continued.member, value: token }], slots) }, false));
    const returned = (page: InvocationOutcome, address: string): unknown => returnedValue(page.body, address, (name) => headerValue(page.headers, name));
    const lists = this.besideLists(operation, records, paging);
    const found = new ListPages(lists);
    const seen = new Set<string>();
    let pages = 0;
    let outcome = await read(undefined);
    if (outcome.status !== invoked.completed && outcome.status !== invoked.in_progress) throw executionFailure(operation, outcome);
    let ended: ReadStop | undefined;
    for (;;) {
      found.add(outcome.body);
      pages += outcome.pages ?? 1;
      const token = continued === undefined ? undefined : returned(outcome, continued.address);
      if (!filled(token) || outcome.status !== invoked.completed) break;
      if (repeatedContinuation(seen, String(token))) { ended = { reason: lifecycleErrors.repeated_pagination_continuation, pages, throttled: false }; break; }
      if (pages >= limits.header_continuation_pages) { ended = { reason: lifecycleStops.max_pages, pages, throttled: false }; break; }
      const page = await read(token);
      if (page.status !== invoked.completed && page.status !== invoked.in_progress) { ended = { reason: lifecycleStops.page_refused, pages, throttled: false, ...(page.error === undefined ? {} : { page_error: page.error }) }; break; }
      outcome = page;
    }
    const next = paging[KEYS.next];
    const lastPage = paging[KEYS.by] !== pagingModes["first-page-only"] || next !== undefined && !filled(returned(outcome, next));
    const complete = ended === undefined && outcome.status === invoked.completed && outcome.complete !== false && lastPage;
    const stop = complete ? undefined : ended ?? outcome.read_stop;
    const facts = { complete, first_page_only: !complete && paging[KEYS.by] === pagingModes["first-page-only"], pages, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }), ...(stop === undefined ? {} : { stop }) };
    for (const list of lists) await this.keep(operation, list, values, { ...found.read(list), ...facts });
    return this.held(operation, records, values)!;
  }
}
