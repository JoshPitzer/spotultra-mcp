import type { JsonObject } from "@spotultra/server-core";
import type { RunState, RunItem, DigestIndex, Selection, Pick as RunPick, RecordToken, StepResult, FileRun, RecordRun, ReviewedStage, RecordProgressTracker, NestedSelectionProgress, ChildMatchProgress, RecordConditionProgress, OffsetReadProgress } from "./types.js";

type CollectionView<T> = T extends ReadonlyMap<infer K, infer V> ? ReadonlyMap<K, CollectionView<V>>
  : T extends WeakMap<infer K, infer V> ? Pick<WeakMap<K, CollectionView<V>>, "get" | "has">
  : T extends ReadonlySet<infer V> ? ReadonlySet<V>
  : T extends readonly (infer V)[] ? readonly CollectionView<V>[]
  : T extends NonNullable<FileRun["inventory"]> ? { readonly found: ReadonlyMap<string, import("@spotultra/server-core").LocalFile> }
  : T extends RunItem ? RunItemView
  : T extends ReviewedStage | NestedSelectionProgress | ChildMatchProgress | RecordConditionProgress | OffsetReadProgress ? StateView<T>
  : T extends RecordProgressTracker ? Pick<T, "snapshot">
  : T extends object ? Readonly<T> : T;

export type StateView<T> = { readonly [K in keyof T]: CollectionView<T[K]> };
export type RunItemView = Omit<RunItem, "steps" | "selections" | "lookups"> & {
  readonly steps: ReadonlyMap<string, Readonly<RunItem["steps"] extends Map<string, infer V> ? V : never>>;
  readonly selections?: ReadonlyMap<string, import("./types.js").Selection>;
  readonly lookups?: ReadonlyMap<string, import("./types.js").ListRead>;
};
export type RunView = StateView<RunState>;
export type ProgressItem = Omit<RunItemView, "steps"> & Pick<RunItem, "steps">;
export type SelectionItem = Omit<RunItemView, "selections" | "lookups"> & Pick<RunItem, "selections" | "lookups">;
type StageProgressKeys = "phase" | "cursor" | "onceDone" | "nextWriteAt" | "batchEnd" | "totalBytes" | "inventory" | "progress";
export type StageProgress<T extends ReviewedStage> = Omit<StateView<T>, StageProgressKeys> & Pick<T, Extract<keyof T, StageProgressKeys>>;
type OwnedFields<K extends keyof RunState> = {
  [P in keyof Pick<RunState, K>]: P extends "fileRun" ? StageProgress<FileRun> : P extends "recordRun" ? StageProgress<RecordRun> : P extends "items" ? ProgressItem[] : P extends "once" ? ProgressItem : RunState[P];
};
export type RunCapability<K extends keyof RunState> = Omit<RunView, K> & OwnedFields<K>;
export type ReviewCapability = Omit<RunCapability<"confirmation" | "confirmed">, "fileRun" | "recordRun"> & Pick<RunState, "fileRun" | "recordRun">;

const aggregates = new WeakMap<object, RunState>();

export function cacheDigestIndex(run: RunView, index: DigestIndex): void {
  (aggregates.get(run) ?? run as RunState).digestIndex = index;
}

export class RunSelectionState {
  constructor(private readonly run: RunCapability<"selections" | "chosen" | "picks">) {}

  selectedAt(ref: string, item?: RunItemView): Selection | undefined {
    const step = this.run.plan.steps.find((candidate) => candidate.key === ref);
    const selections = step?.repeat !== undefined && item !== undefined ? this.item(item)!.selections ??= new Map() : this.run.selections;
    return selections.get(ref);
  }

  remember(ref: string, selection: Selection): void { this.run.selections.set(ref, selection); }

  item(item: RunItemView | undefined): SelectionItem | undefined { return item as SelectionItem | undefined; }

  take(ref: string, item?: SelectionItem): Selection | undefined {
    const selections = item === undefined ? this.run.selections : item.selections ??= new Map();
    const selection = selections?.get(ref);
    selections?.delete(ref);
    return selection;
  }

  accept(step: string, selection: Selection | undefined, choice: RunState["chosen"][number], pick: () => RunPick, item?: RunItemView): void {
    if (item === undefined) { if (selection !== undefined) this.run.selections.set(step, selection); }
    else {
      const target = this.item(item)!;
      if (selection === undefined) target.selections?.delete(step);
      else (target.selections ??= new Map()).set(step, selection);
    }
    this.run.chosen.push(choice);
    this.run.picks.push(pick());
  }
}

export class RunTokenState {
  constructor(readonly view: Pick<RunView, "id" | "owner" | "plan" | "tokens">, private readonly local: Map<string, RecordToken>) {}
  keep(key: string, value: RecordToken): void { this.local.set(key, value); }
  handed(result: Readonly<StepResult>, tokens: JsonObject): void { (result as StepResult).handle_tokens = tokens; }
}

export class RunProgressState {
  constructor(private readonly run: RunCapability<"items" | "once" | "loadedScopes" | "in_flight" | "sent" | "withheld" | "fileRun" | "recordRun">) {}

  items(): readonly ProgressItem[] | undefined { return this.run.items; }
  setItems(items: ProgressItem[]): void { this.run.items = items; }
  ensureItems(): void { this.run.items ??= []; }
  once(): ProgressItem { return this.run.once ??= { index: 0, name: "", steps: new Map() }; }
  beginScope(): ReadonlySet<string> { return this.run.loadedScopes ??= new Set(); }
  appendScope(ref: string, members: readonly RunItem[], loaded: ReadonlySet<string>): void {
    const items = this.run.items!;
    for (const item of members) items.push({ ...item, index: items.length, setRef: ref });
    (loaded as Set<string>).add(ref);
  }
  withheld(value: RunState["withheld"]): void { this.run.withheld = value; }
  flight(item: RunItemView, step: string): void { this.run.in_flight = { item, step }; }
  clearFlight(): void { delete this.run.in_flight; }
  sent(value: boolean): void { this.run.sent = value; }
  item(item: RunItemView): ProgressItem { return item as ProgressItem; }
  forgetResult(item: RunItemView | undefined, step: string): void { if (item !== undefined) this.item(item).steps.delete(step); }
  file(create: () => StageProgress<FileRun>): StageProgress<FileRun> { return this.run.fileRun ??= create(); }
  record(create: () => StageProgress<RecordRun>): StageProgress<RecordRun> { return this.run.recordRun ??= create(); }
  replaceRecord(stage: StageProgress<RecordRun>): StageProgress<RecordRun> { return this.run.recordRun = stage; }
}

export class RunStateOwner {
  readonly selection: RunSelectionState;
  readonly tokens: RunTokenState;
  readonly progress: RunProgressState;

  constructor(private readonly run: RunState) {
    aggregates.set(run, run);
    this.selection = new RunSelectionState(this.capability(["selections", "chosen", "picks"]));
    this.tokens = new RunTokenState(this.capability([]), run.tokens);
    this.progress = new RunProgressState(this.capability(["items", "once", "loadedScopes", "in_flight", "sent", "withheld", "fileRun", "recordRun"]));
  }

  catalog() { return this.capability([]); }
  transport() { return this.capability(["notes"]); }
  inputs() { return this.capability(["conversions", "notes"]); }
  lists() { return this.capability(["kinFailures", "notes", "origins", "unions", "offsetReads", "reads"]); }
  selecting() { return this.capability(["selections", "lookups", "chosen", "unlisted", "notes", "childMatches", "recordConditions", "nestedSelection", "goneParents", "gone", "unreadable", "matched", "childReads"]); }
  items() { return this.capability([]); }
  dispatch() { return this.capability(["ownReads", "origins", "notes"]); }
  batches() { return this.capability([]); }
  recovery() { return this.capability([]); }
  review(): ReviewCapability { return this.capability(["confirmation", "confirmed", "fileRun", "recordRun"]) as ReviewCapability; }
  execution(): RunCapability<"picked"> { return this.capability(["picked"]); }

  private capability<K extends keyof RunState>(keys: readonly K[]): RunCapability<K> {
    const writable = new Set<keyof RunState>(keys);
    const access = new Proxy(Object.create(null) as RunCapability<K>, {
      get: (_target, key) => Reflect.get(this.run, key),
      set: (_target, key, value) => writable.has(key as K) && Reflect.set(this.run, key, value),
      deleteProperty: (_target, key) => writable.has(key as K) && Reflect.deleteProperty(this.run, key),
      has: (_target, key) => key in this.run,
      ownKeys: () => Reflect.ownKeys(this.run),
      getOwnPropertyDescriptor: (_target, key) => key in this.run ? { enumerable: true, configurable: true } : undefined,
    });
    aggregates.set(access, this.run);
    return access;
  }
}
