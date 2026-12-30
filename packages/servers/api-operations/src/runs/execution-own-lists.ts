import { KEYS, collectionPath, executionConfig, interleave, isObject, resolveSelect, selectedRecord, type InvocationOutcome, type InvocationStatus, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { ownPlaces, tableOf, type OwnList, type OwnPlace, type PlanStep } from "../planning/execution-contract.js";
import type { ProgressItem, ReadStepCapability } from "./state.js";
import { runsConfig } from "./config.js";
import { recordOrigin } from "./run-facts.js";
import { restatedMembers, withoutRestated } from "./restated-inputs.js";
import { kinComplete } from "./match.js";
import type { ListRead, OwnRead, StepList } from "./types.js";
import { placed, type MemberValue } from "./values.js";
import type { RunCatalog } from "./execution-catalog.js";
import type { RunLists } from "./execution-lists.js";
import type { RunSelection } from "./execution-selection.js";

const { limits, members, texts } = runsConfig;
const sections = members.sections;
const invoked = executionConfig.invoke.statuses;
const argumentNames = executionConfig.arguments;

interface PlacedRead {
  readonly place: OwnPlace;
  readonly read: ListRead;
}

export interface OwnListsFetched {
  readonly single: boolean;
  readonly reads: readonly PlacedRead[];
  readonly others: readonly { readonly place: OwnPlace; readonly read: ListRead | undefined }[];
}

export interface OwnListRead extends PlacedRead {
  readonly shown: readonly unknown[];
  readonly whole?: number;
}

export interface OwnStepRead extends Pick<OwnListsFetched, "single" | "others"> {
  readonly asked: readonly OwnListRead[];
}

export class RunOwnLists {
  constructor(private readonly run: ReadStepCapability, private readonly catalog: Pick<RunCatalog, "lists" | "preparedForm">, private readonly lists: Pick<RunLists, "readList" | "held">, private readonly selection: Pick<RunSelection, "matching">) {}

  asked(goal: PlanStep, tracked: boolean): readonly OwnPlace[] {
    const places = ownPlaces(goal.key, this.catalog.lists(goal.operation));
    if (places.length === 1 && !tracked) return places;
    return places.filter((place) => this.stated(goal, place) !== undefined);
  }

  async fetch(goal: PlanStep, asked: readonly OwnPlace[], values: Record<string, unknown>, entries: readonly MemberValue[]): Promise<OwnListsFetched> {
    const reads: PlacedRead[] = [];
    for (const place of asked) reads.push({ place, read: await this.lists.readList(goal.operation, place.list[KEYS.records], place.list[KEYS.paging], values, entries) });
    const places = ownPlaces(goal.key, this.catalog.lists(goal.operation));
    const others = places.filter((place) => !asked.some((entry) => entry.ref === place.ref)).map((place) => ({ place, read: this.lists.held(goal.operation, place.list[KEYS.records], values) }));
    return { single: places.length === 1, reads, others };
  }

  async match(item: ProgressItem, goal: PlanStep, fetched: OwnListsFetched, entries: readonly MemberValue[]): Promise<OwnStepRead> {
    const asked: OwnListRead[] = [];
    for (const { place, read } of fetched.reads) asked.push(await this.matched(item, goal, place, read, entries));
    return { single: fetched.single, asked, others: fetched.others };
  }

  outcome(own: OwnStepRead): InvocationOutcome {
    const [first] = own.asked;
    const beside = first!.read.beside;
    const facts = { status: invoked.completed as InvocationStatus, sent: true, complete: own.asked.every((entry) => entry.read.complete), ...(beside === undefined ? {} : { body: beside }) };
    if (own.single) return { ...facts, result: this.result(first!) };
    return {
      ...facts,
      result: {
        [sections.lists]: Object.fromEntries(own.asked.map((entry) => [entry.place.ref, this.result(entry)])),
        ...tableOf(sections.other_lists, own.others.map(({ place, read }) => ({ [members.table_keys.ref]: place.ref, ...this.state(read) })), members.tables.other_lists, members.table_keys.ref, members.tables.other_lists),
        ...(beside === undefined || Object.keys(beside).length === 0 ? {} : { [sections.fields]: beside }),
      },
    };
  }

  handedBody(own: OwnStepRead): Readonly<Record<string, unknown>> {
    const read = [...own.asked, ...own.others].flatMap(({ place, read }) => {
      const path = collectionPath(place.list[KEYS.records]);
      return path === undefined || read === undefined || !read.complete || read.unreturned === true ? [] : [{ path, records: read.records.filter((record) => recordOrigin(this.run, record) === undefined) }];
    });
    return read.reduce<Readonly<Record<string, unknown>>>((body, { path, records }) => placed(body, path, records), { ...own.asked[0]!.read.beside });
  }

  stepLists(own: OwnStepRead): Readonly<Record<string, StepList>> {
    return Object.fromEntries([
      ...own.asked.map(({ place, read, shown, whole }) => [place.ref, { asked: true, records: shown, complete: read.complete, returned: read.unreturned !== true, ...(whole === undefined ? {} : { records_read: whole }) }] as const),
      ...own.others.flatMap(({ place, read }) => read === undefined ? [] : [[place.ref, { asked: false, records: read.records, complete: read.complete, returned: read.unreturned !== true }] as const]),
    ]);
  }

  private stated(goal: PlanStep, place: OwnPlace): OwnList | undefined {
    return goal.own?.find((entry) => entry.ref === place.ref);
  }

  private state(read: ListRead | undefined): JsonObject {
    if (read === undefined || read.unreturned === true) return { [sections.total]: null };
    return { [sections.total]: read.records.length, ...(read.complete ? {} : { [sections.list_complete]: false }) };
  }

  private async matched(item: ProgressItem, goal: PlanStep, place: OwnPlace, read: ListRead, entries: readonly MemberValue[]): Promise<OwnListRead> {
    const own = this.stated(goal, place);
    const filtered = own !== undefined && own.where.length > 0 && (place.key === goal.key || read.unreturned !== true);
    const kept = filtered ? await this.filtered(item, goal, own, read) : read;
    const selected = this.selected(goal, place);
    const restated = selected.length > 0 ? [] : restatedMembers(place.list, this.run.plan.inputs.filter((input) => input.step === goal.key), entries, item.identity);
    const shown = kept.records.map((record) => {
      const view = withoutRestated(selectedRecord(record, place.list[KEYS.records], selected), restated);
      const origin = recordOrigin(this.run, record);
      if (origin !== undefined && view !== record && isObject(view)) this.run.origins.set(view, origin);
      return view;
    });
    return { place, read: kept, shown, ...(filtered ? { whole: read.records.length } : {}) };
  }

  private async filtered(item: ProgressItem, goal: PlanStep, own: OwnList, read: ListRead): Promise<ListRead> {
    const matched = await this.selection.matching({ ...goal, key: own.key }, own.source, read, own.where, item.index);
    const gathered = this.run.ownReads.get(own.key) ?? new Map<number, OwnRead>();
    gathered.set(item.index, { parent: { name: item.name, id: item.identity ?? null }, read, records: matched.records, undecided: matched.undecided, ...(matched.excluded === undefined ? {} : { excluded: matched.excluded }) });
    this.run.ownReads.set(own.key, gathered);
    return { ...read, records: [...matched.records] };
  }

  private selected(goal: PlanStep, place: OwnPlace): readonly string[] {
    const select = this.run.projection[argumentNames.select];
    const stated = Array.isArray(select) ? select.filter((path): path is string => typeof path === "string") : [];
    const selectable = this.catalog.preparedForm(goal.operation)?.selectable;
    const paths = selectable === undefined ? stated : resolveSelect(selectable, stated).paths;
    return place.key === goal.key ? paths : paths.filter((path) => path.startsWith(place.list[KEYS.records]));
  }

  private result({ place, read, shown: records, whole }: OwnListRead): JsonObject {
    if (place.key === place.ref && read.unreturned === true) return { [sections.total]: null };
    const asked = this.run.projection[argumentNames.max_items];
    const shown = typeof asked === "number" ? asked : limits.read_default_limit;
    return { [sections.records]: records.slice(0, shown) as JsonValue, [sections.total]: read.records.length, ...(whole === undefined ? {} : { [sections.records_read]: whole }), ...(records.length > shown ? { [sections.records_listed]: shown, [sections.rest]: interleave(texts.records_rest, [String(shown), String(records.length), this.run.id, place.key, String(shown)]) } : {}), ...(read.complete ? {} : { [sections.list_complete]: false }), ...(read.first_page_only ? { first_page_only: true } : {}), ...(read.in_kind === undefined ? {} : { [sections.in_kind]: read.in_kind as unknown as JsonValue, [sections.in_kind_complete]: kinComplete(read), [sections.in_kind_only]: read.records.filter((record) => recordOrigin(this.run, record) !== undefined).length }) };
  }
}
