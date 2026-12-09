import { shareIdentityIndex } from "./identity-index.js";
import type { JsonObject } from "@spotultra/server-core";
import type { RunState, RunItem, Selection, Pick as RunPick, RecordToken, StepResult, FileRun, RecordRun, ReviewedStage, StateView, RunItemView, RunView } from "./types.js";

export type { StateView, RunItemView, RunView } from "./types.js";

export type ProgressItem = Omit<RunItemView, "steps"> & Pick<RunItem, "steps">;
export type SelectionItem = Omit<RunItemView, "selections" | "lookups"> & Pick<RunItem, "selections" | "lookups">;
type StageProgressKeys = "phase" | "cursor" | "onceDone" | "nextWriteAt" | "batchEnd" | "totalBytes" | "inventory" | "progress";
export type StageProgress<T extends ReviewedStage> = Omit<StateView<T>, StageProgressKeys> & Pick<T, Extract<keyof T, StageProgressKeys>>;
type OwnedFields<K extends keyof RunState> = {
  [P in keyof Pick<RunState, K>]: P extends "fileRun" ? StageProgress<FileRun> : P extends "recordRun" ? StageProgress<RecordRun> : P extends "items" ? ProgressItem[] : P extends "once" ? ProgressItem : RunState[P];
};
export type RunCapability<R extends keyof RunState, K extends keyof RunState> = Pick<RunView, Exclude<R, K>> & OwnedFields<K>;
type RunAccess = Partial<{ [K in keyof RunState]: K extends "fileRun" | "recordRun" ? "read" | "write" | "review" : "read" | "write" }>;
type AccessFields<T, A> = Extract<{ [K in keyof T]: T[K] extends A ? K : never }[keyof T], keyof RunState>;
type FieldCapability<T extends RunAccess> = RunCapability<AccessFields<T, "read">, AccessFields<T, "write">> & Pick<RunState, AccessFields<T, "review">>;
export type BatchesCapability = ReturnType<RunStateOwner["batches"]>;
export type CatalogCapability = ReturnType<RunStateOwner["catalog"]>;
export type DispatchCapability = ReturnType<RunStateOwner["dispatch"]>;
export type InputsCapability = ReturnType<RunStateOwner["inputs"]>;
export type ItemsCapability = ReturnType<RunStateOwner["items"]>;
export type ListsCapability = ReturnType<RunStateOwner["lists"]>;
export type ReadStepCapability = RunCapability<"projection", "origins" | "ownReads">;
export type RecoveryCapability = ReturnType<RunStateOwner["recovery"]>;
export type SelectionCapability = ReturnType<RunStateOwner["selecting"]>;
export type StepResultsCapability = RunCapability<"id" | "once" | "plan", never>;
export type TrackedReadsCapability = RunCapability<"items" | "once" | "plan", never>;
export type TransportCapability = ReturnType<RunStateOwner["transport"]>;
export type WriteStepCapability = RunCapability<"confirmed" | "fileRun" | "id" | "once" | "projection" | "recordRun" | "sent", "notes">;
export type ReviewCapability = ReturnType<RunStateOwner["review"]>;
export type SelectionLookupCapability = RunCapability<"plan", "notes">;
export type SelectionMatchingCapability = RunCapability<"origins" | "plan", "childMatches" | "notes" | "recordConditions" | "selections" | "unreadable">;
export type SelectionTraversalCapability = RunCapability<"items" | "on_failure" | "once" | "plan" | "selections", "childMatches" | "childReads" | "gone" | "goneParents" | "matched" | "nestedSelection" | "notes" | "recordConditions">;

export type ExecutionCapability = ReturnType<RunStateOwner["execution"]>;

export class RunSelectionState {
  constructor(private readonly run: RunCapability<"plan", "selections" | "chosen" | "picks">) {}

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
  constructor(private readonly run: RunCapability<never, "items" | "once" | "loadedScopes" | "in_flight" | "sent" | "withheld" | "fileRun" | "recordRun">) {}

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
    this.selection = new RunSelectionState(this.capability({ plan: "read", selections: "write", chosen: "write", picks: "write" }));
    this.tokens = new RunTokenState(this.capability({ id: "read", owner: "read", plan: "read", tokens: "read" }), run.tokens);
    this.progress = new RunProgressState(this.capability({ items: "write", once: "write", loadedScopes: "write", in_flight: "write", sent: "write", withheld: "write", fileRun: "write", recordRun: "write" }));
  }

  catalog() { return this.capability({ plan: "read" }); }
  transport() { return this.capability({ fileRun: "read", projection: "read", recordRun: "read", notes: "write" }); }
  inputs() { return this.capability({ items: "read", once: "read", origins: "read", plan: "read", selections: "read", unlisted: "read", conversions: "write", notes: "write" }); }
  lists() { return this.capability({ id: "read", plan: "read", kinFailures: "write", notes: "write", origins: "write", unions: "write", offsetReads: "write", reads: "write" }); }
  selecting() { return this.capability({ items: "read", on_failure: "read", once: "read", origins: "read", ownReads: "read", picks: "read", plan: "read", recheckTargets: "read", sent: "read", selections: "write", lookups: "write", chosen: "write", unlisted: "write", notes: "write", childMatches: "write", recordConditions: "write", nestedSelection: "write", goneParents: "write", gone: "write", unreadable: "write", matched: "write", childReads: "write" }); }
  items() { return this.capability({ items: "read", loadedScopes: "read", notes: "read", on_failure: "read", once: "read", origins: "read", plan: "read", selections: "read", withheld: "read" }); }
  dispatch() { return this.capability({ confirmed: "read", fileRun: "read", id: "read", items: "read", on_failure: "read", once: "read", plan: "read", projection: "read", recordRun: "read", sent: "read", ownReads: "write", origins: "write", notes: "write" }); }
  batches() { return this.capability({ items: "read", loadedScopes: "read", on_failure: "read", once: "read", plan: "read", status: "read", withheld: "read" }); }
  recovery() { return this.capability({ items: "read", on_failure: "read", once: "read", plan: "read", recheckTargets: "read" }); }
  review() { return this.capability({ id: "read", items: "read", kinFailures: "read", matched: "read", on_failure: "read", origins: "read", owner: "read", plan: "read", previousApproval: "read", selections: "read", unlisted: "read", withheld: "read", confirmation: "write", confirmed: "write", fileRun: "review", recordRun: "review" }); }
  execution() { return this.capability({ items: "read", lookups: "read", owner: "read", plan: "read", questions: "read", recheckTargets: "read", selections: "read", tokens: "read", picked: "write" }); }

  private capability<const T extends RunAccess>(fields: T): FieldCapability<T> {
    const entries = Object.entries(fields);
    const readable = new Set<PropertyKey>(entries.map(([key]) => key));
    const writable = new Set<PropertyKey>(entries.filter(([, mode]) => mode !== "read").map(([key]) => key));
    const access = new Proxy(Object.create(null) as FieldCapability<T>, {
      get: (_target, key) => readable.has(key) ? Reflect.get(this.run, key) : undefined,
      set: (_target, key, value) => writable.has(key) && Reflect.set(this.run, key, value),
      deleteProperty: (_target, key) => writable.has(key) && Reflect.deleteProperty(this.run, key),
      has: (_target, key) => readable.has(key) && key in this.run,
      ownKeys: () => Reflect.ownKeys(this.run).filter((key) => readable.has(key)),
      getOwnPropertyDescriptor: (_target, key) => readable.has(key) && key in this.run ? { enumerable: true, configurable: true } : undefined,
    });
    shareIdentityIndex(this.run, access);
    return access;
  }
}
