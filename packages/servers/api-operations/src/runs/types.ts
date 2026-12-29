import type { FileEvidence } from "./file-evidence.js";
import type { Plan, PlanRequest, Question, ReaderKind, SetCondition } from "../planning/execution-contract.js";
import type { runsConfig } from "./config.js";
import type { ComposedInvocation, IdentitySource, InvocationContinuation, InvocationStatus, JsonObject, JsonValue, ListEntry, LocalFile, ReadStop } from "@spotultra/server-core";

type RunStatus = (typeof runsConfig.codes.statuses)[keyof typeof runsConfig.codes.statuses] | typeof runsConfig.limits.running_status;

type StepOutcome = InvocationStatus | (typeof runsConfig.codes.outcomes)[keyof typeof runsConfig.codes.outcomes];

type Phase = (typeof runsConfig.codes.phases)[keyof typeof runsConfig.codes.phases];

export interface KinFailure {
  readonly operation: string;
  readonly input?: string;
  readonly value?: JsonValue;
  readonly status: string;
  readonly http_status?: number;
  readonly code?: string;
}

export interface KinReport {
  readonly group: string;
  readonly operation: string;
  readonly reads: number;
  readonly matched: number;
  readonly added: number;
  readonly differing: number;
  readonly skipped: number;
  readonly unmapped: number;
  readonly incomplete: boolean;
  readonly unavailable?: string;
  readonly failures: readonly KinFailure[];
}

export interface RecordOrigin {
  readonly group: string;
  readonly operation: string;
  readonly key: JsonValue;
  readonly record: unknown;
  readonly members: ReadonlySet<string>;
  readonly writes: readonly string[];
}

export interface Withheld {
  readonly name: string;
  readonly id: JsonValue;
  readonly found_through: string;
  readonly reason: string;
}

export type Fits = (records: readonly unknown[]) => boolean;

export interface ListRead {
  readonly records: readonly unknown[];
  readonly complete: boolean;
  readonly first_page_only: boolean;
  readonly pages: number;
  readonly http_status?: number;
  readonly in_kind?: readonly KinReport[];
  readonly stop?: ReadStop;
  readonly parents?: readonly Parent[];
  readonly beside?: JsonObject;
  readonly unreturned?: true;
  readonly first?: ListRead;
}

type Parent = {
  readonly name: string;
  readonly id: JsonValue;
};

export interface ProbeRead {
  readonly operation: string;
  readonly kind: ReaderKind;
  readonly status: string;
  readonly http_status?: number;
}

export interface OutsideList {
  readonly id: JsonValue;
  readonly list: string;
  readonly collection: string;
  readonly list_complete: boolean;
  readonly name?: string;
  readonly proven_by: ProbeRead;
  readonly tried: readonly ProbeRead[];
}

export type UnverifiedLookup = {
  readonly owner: Parent;
  readonly record?: Parent;
  readonly operation: string;
  readonly http_status: number;
};

export interface Selection {
  readonly indices?: readonly number[];
  readonly unverified?: readonly UnverifiedLookup[];
  readonly owners?: readonly OuterRecord[];
  readonly records: readonly unknown[];
  readonly identities: readonly JsonValue[];
  readonly names: readonly string[];
  readonly read: ListRead;
  readonly outside_list?: readonly OutsideList[];
  readonly excluded?: readonly Excluded[];
  readonly undecided?: readonly string[];
  readonly child_reads?: readonly ChildReads[];
  readonly unreadable?: readonly Unreadable[];
  readonly gone?: readonly Gone[];
  readonly list?: string;
}

interface MatchedChild {
  readonly condition_ref: string;
  readonly says?: string;
  readonly lower_bound?: number;
  readonly upper_bound?: number | null;
  readonly distinct_count?: number;
  readonly missing_values?: number;
  readonly ordering?: JsonObject;
  readonly outcome?: (typeof runsConfig.codes.child_outcomes)[keyof typeof runsConfig.codes.child_outcomes];
  readonly list: string;
  readonly count: number;
  readonly records: readonly JsonObject[];
}

interface Picked {
  readonly selection: Selection;
  readonly source: IdentitySource;
  readonly list?: ListEntry;
}

export interface Conversion {
  readonly ref: string;
  readonly read: JsonValue;
  readonly sent: JsonValue;
  readonly from: string;
  readonly to: string;
}

export interface Unreadable {
  readonly member: string;
  readonly compare: string;
  readonly count: number;
  readonly present: number;
  readonly example: JsonValue;
}

export interface Gone {
  readonly name: string;
  readonly id: JsonValue;
  readonly list: string;
  readonly http_status?: number;
  readonly error_code?: string;
}

export interface Excluded {
  readonly member: string;
  readonly values: readonly JsonValue[];
  readonly names: readonly string[];
  readonly taken: boolean;
  readonly reason: string;
}

interface ChildReads {
  readonly records: readonly unknown[];
  readonly parents: readonly Parent[];
}

export interface OwnRead {
  readonly parent: Parent;
  readonly read: ListRead;
  readonly records: readonly unknown[];
  readonly undecided: readonly string[];
  readonly excluded?: readonly Excluded[];
}

export interface StepResult {
  outcome: StepOutcome;
  http_status?: number;
  body?: unknown;
  headers?: Readonly<Record<string, string>>;
  located?: Readonly<Record<string, unknown>>;
  result?: Readonly<Record<string, unknown>>;
  error?: Readonly<Record<string, unknown>>;
  continuation?: InvocationContinuation;
  note?: string;
  handle_tokens?: JsonObject;
  records?: readonly unknown[];
  held?: readonly unknown[];
  list_complete?: boolean;
  lists?: Readonly<Record<string, StepList>>;
  returned?: readonly Returned[];
  collected?: readonly string[];
  undecided?: readonly Undecided[];
  lacking?: readonly Lacking[];
}

export interface StepList {
  readonly asked: boolean;
  readonly records: readonly unknown[];
  readonly complete: boolean;
  readonly returned: boolean;
  readonly records_read?: number;
}

export interface Undecided {
  readonly ref: string;
  readonly read: number;
  readonly gone: boolean;
  readonly tokens: readonly string[];
}

export interface ReturnedNothing {
  readonly step: string;
  readonly inputs: readonly string[];
  readonly lists: readonly string[];
  readonly steps: readonly string[];
}

export interface Lacking {
  readonly refs: readonly string[];
  readonly says: string;
  readonly seen?: string;
}

export interface Returned {
  readonly ref: string;
  readonly text?: string;
  readonly value: JsonValue;
}

export interface DigestIndex {
  readonly items: readonly RunItemView[];
  readonly count: number;
  readonly byDigest: ReadonlyMap<string, readonly RunItemView[]>;
  readonly groups: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface GoneParent {
  readonly record: unknown;
  readonly name: string;
  readonly id: JsonValue;
}

export interface OuterRecord {
  readonly ref: string;
  readonly outer?: OuterRecord;
  readonly record: unknown;
  readonly identity: JsonValue;
  readonly name: string;
}

export interface RunItem {
  readonly batches?: ReadonlyMap<string, Selection>;
  selections?: Map<string, Selection>;
  lookups?: Map<string, ListRead>;
  readonly conditionValues?: ReadonlyMap<string, JsonValue | undefined>;
  readonly setRef?: string;
  readonly index: number;
  readonly name: string;
  readonly localFile?: LocalFile;
  readonly record?: unknown;
  readonly identity?: JsonValue;
  readonly outer?: OuterRecord;
  readonly batch?: { readonly records: readonly unknown[]; readonly identities: readonly JsonValue[]; readonly indices?: readonly number[] };
  readonly batch_for?: string;
  readonly withheld?: string;
  readonly steps: Map<string, StepResult>;
}

export interface PendingValue {
  readonly member: string;
  readonly step: string;
  readonly returns: string;
  readonly text?: string;
}

export interface PendingWrite {
  readonly step: string;
  readonly item: number;
  readonly composed: ComposedInvocation;
  readonly pending_values?: readonly PendingValue[];
  readonly shown?: ComposedInvocation["display"];
  readonly after?: readonly string[];
  readonly accepted_only?: true;
}

export interface ReviewedWrite {
  readonly step: string;
  readonly item: number;
  readonly sha256: string;
  readonly review_sha256: string;
  readonly request: JsonObject;
  readonly targetProof?: string;
  readonly files: readonly FileEvidence[];
  readonly pending_values?: readonly PendingValue[];
  readonly after?: readonly string[];
  readonly accepted_only?: true;
}

export interface ReviewedStage {
  phase: Phase;
  cursor: number;
  onceDone: boolean;
  preparing?: { readonly key: string; readonly state: object };
  digest: string;
  nextWriteAt: number;
  reviewed: ReviewedWrite[];
  readonly approved: Map<string, ReviewedWrite>;
}

export interface FileRun extends ReviewedStage {
  inventory?: { readonly scan: AsyncGenerator<LocalFile | undefined>; readonly found: Map<string, LocalFile> };
  batchEnd: number;
  totalBytes: number;
  readonly fileSample: { file: JsonObject }[];
  fileSampleBytes: number;
}

export interface RecordProgressSnapshot {
  readonly counts: {
    readonly records: Readonly<Record<string, number>>;
    readonly steps: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly targets: Readonly<Record<string, number>>;
  };
  readonly unfinishedCount: number;
  readonly unfinished: readonly RunItemView[];
}

export interface RecordProgressTracker {
  changed(item: RunItemView): void;
  update(run: globalThis.Pick<RunView, "plan" | "status" | "in_flight" | "once">, items: readonly RunItemView[]): void;
  snapshot(limit: number): RecordProgressSnapshot;
}

export interface RecordRun extends ReviewedStage {
  phase: typeof runsConfig.codes.phases.review | typeof runsConfig.codes.phases.send;
  readonly targetItems: ReadonlyMap<number, RunItemView>;
  readonly progress: RecordProgressTracker;
  readonly evidence: string;
}

export interface NestedSelectionProgress {
  readonly unverified: UnverifiedLookup[];
  cursor: number;
  readonly owners: OuterRecord[];
  readonly reads: ListRead[];
  readonly readFor: OuterRecord[];
  readonly found: { records: unknown[]; where: readonly SetCondition[]; undecided: string[]; excluded: Excluded[] };
}

export interface ChildMatchProgress {
  readonly undecided: unknown[];
  cursor: number;
  readonly kept: unknown[];
  readonly seen: unknown[];
  readonly parents: Parent[];
  reported?: true;
}

export interface RecordConditionProgress {
  cursor: number;
  readonly targets: Map<unknown, JsonValue>;
}

export interface OffsetReadProgress {
  readonly records: unknown[];
  skip: number;
  pages: number;
  status?: number;
  beside?: JsonObject;
}

interface Approval {
  readonly digest: string;
  readonly skip_digest?: string;
  readonly evidence: string;
}

export interface Confirmation extends Approval {
  readonly recheckAfter: number;
  readonly writes: readonly PendingWrite[];
  readonly reviewed?: readonly ReviewedWrite[];
}

interface RunStop {
  readonly reason: string;
  readonly detail: string;
  readonly facts?: JsonObject;
}

export interface RunState {
  readonly id: string;
  readonly owner: string;
  readonly start_token?: string;
  request: PlanRequest;
  plan: Plan;
  readonly projection: Readonly<Record<string, unknown>>;
  recheckTargets?: boolean;
  status: RunStatus;
  busy: boolean;
  readonly reads: Map<string, ListRead>;
  selections: Map<string, Selection>;
  readonly lookups: Map<string, ListRead>;
  readonly unions: Map<string, ListRead>;
  readonly gone: Gone[];
  goneParents: WeakMap<object, Set<string>>;
  readonly unreadable: Unreadable[];
  readonly conversions: Conversion[];
  readonly picked: Map<string, Picked>;
  readonly matched: WeakMap<object, MatchedChild[]>;
  readonly childReads: Map<string, ChildReads>;
  readonly ownReads: Map<string, Map<number, OwnRead>>;
  readonly kinFailures: Map<string, KinFailure>;
  readonly origins: WeakMap<object, RecordOrigin>;
  readonly unlisted: WeakMap<object, OutsideList>;
  withheld: Withheld[];
  items?: RunItem[];
  loadedScopes?: Set<string>;
  fileRun?: FileRun;
  recordRun?: RecordRun;
  nestedSelection?: NestedSelectionProgress;
  childMatches?: Map<string, ChildMatchProgress>;
  recordConditions?: Map<string, RecordConditionProgress>;
  offsetReads?: Map<string, OffsetReadProgress>;
  once?: RunItem;
  confirmed: Map<string, PendingWrite>;
  confirmation?: Confirmation;
  previousApproval?: Approval;
  on_failure?: typeof runsConfig.codes.on_failure.skip;
  discarded?: number;
  questions: Question[];
  stop?: RunStop;
  notes: string[];
  sent: boolean;
  readonly tokens: Map<string, RecordToken>;
  readonly picks: Pick[];
  stopped_at?: number;
  in_flight?: { readonly item: RunItemView; readonly step: string };
}

export interface Pick {
  readonly item?: number;
  readonly scope?: string;
  readonly selection?: JsonObject;
  readonly ref: string;
  readonly token: string;
}

export interface RecordToken {
  readonly kind: (typeof runsConfig.codes.token_kinds)[keyof typeof runsConfig.codes.token_kinds];
  readonly operation: string;
  readonly list?: string;
  readonly value: JsonValue;
  readonly record?: unknown;
  readonly name: string;
}

type CollectionView<T> = T extends ReadonlyMap<infer K, infer V> ? ReadonlyMap<K, CollectionView<V>>
  : T extends WeakMap<infer K, infer V> ? globalThis.Pick<WeakMap<K, CollectionView<V>>, "get" | "has">
  : T extends ReadonlySet<infer V> ? ReadonlySet<V>
  : T extends readonly (infer V)[] ? readonly CollectionView<V>[]
  : T extends NonNullable<FileRun["inventory"]> ? { readonly found: ReadonlyMap<string, LocalFile> }
  : T extends RunItem ? RunItemView
  : T extends ReviewedStage | NestedSelectionProgress | ChildMatchProgress | RecordConditionProgress | OffsetReadProgress ? StateView<T>
  : T extends RecordProgressTracker ? globalThis.Pick<T, "snapshot">
  : T extends object ? Readonly<T> : T;

export type StateView<T> = { readonly [K in keyof T]: CollectionView<T[K]> };
export type RunItemView = Omit<RunItem, "steps" | "selections" | "lookups"> & {
  readonly steps: ReadonlyMap<string, Readonly<RunItem["steps"] extends Map<string, infer V> ? V : never>>;
  readonly selections?: ReadonlyMap<string, Selection>;
};
export type RunView = StateView<RunState>;
