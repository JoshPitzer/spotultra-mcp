import { ApiOperationsError, type CompareMode, type DefaultPart, type EnumChoices, type MemberDeprecation, type RunParameters, type ContentCarry, type FileSet, type GroupRule, type IdentitySource, type JobState, type JsonObject, type JsonValue, type KinLayer, type ListEntry, type SecretInput, type LoadedValueSource, type Paging, type ValueKind, type ValueSourceFailure, type ValueSourceLayer, type ItemDefinition, type ItemDefinitionFailure } from "@spotultra/server-core";

export type InputState = "stated" | "defaulted" | "searched" | "set" | "each" | "same_as" | "from_record" | "supplied_by_step" | "same_record" | "fixed" | "context" | "runtime" | "left_out" | "not_chosen" | "awaiting_choice" | "unresolved" | "blocked";

export type StepRole = "goal" | "lookup" | "selection" | "condition" | "child_list" | "search";

export type StepEffect = "read" | "write";

export interface Answer {
  readonly match?: Readonly<Record<string, JsonValue>>;
  readonly id?: string;
  readonly token?: string;
  readonly set?: "all" | { readonly where: Readonly<Record<string, JsonValue>> } | FileSet;
  readonly elements?: readonly Readonly<Record<string, JsonValue>>[];
  readonly same_as?: string;
  readonly value?: JsonValue;
  readonly branch?: JsonValue;
  readonly from_record?: { readonly set: string; readonly member: string };
  readonly file?: FileAnswer;
  readonly files?: readonly FileAnswer[];
  readonly returned?: ReturnedField;
  readonly raw?: JsonValue;
  readonly word?: JsonValue;
  readonly shown?: string;
  readonly per_element?: true;
  readonly matches?: readonly ElementMatch[];
  readonly absent?: readonly (readonly number[])[];
}

export interface ReturnedField {
  readonly step: string;
  readonly member: string;
}

export interface FileAnswer {
  readonly path: string;
  readonly fill?: Readonly<Record<string, ReturnedField>>;
}

export interface FileFill {
  readonly step: string;
  readonly returns: string;
}

export interface FileUse {
  readonly path: string;
  readonly fill?: Readonly<Record<string, FileFill>>;
}

export interface ElementMatch {
  readonly at: readonly number[];
  readonly match: Readonly<Record<string, JsonValue>>;
}

export interface Goal {
  readonly operations: readonly string[];
}

export interface ListChild {
  readonly list: string;
  readonly child: string;
}

export interface PlanRequest {
  readonly goal: Goal;
  readonly answers: Readonly<Record<string, Answer>>;
  readonly refused: readonly AnswerRefusal[];
  readonly expand?: readonly ListChild[];
  readonly lists?: true;
}

export interface SelectSpec {
  readonly step: string;
  readonly match?: Readonly<Record<string, JsonValue>>;
  readonly id?: string;
  readonly token?: string;
  readonly pool?: readonly SelectSpec[];
}

export interface ElementLookup extends SelectSpec {
  readonly at: readonly number[];
}

export interface ConditionTest {
  readonly operator: string;
  readonly operand: JsonValue;
}

export interface SetCondition {
  readonly comparison?: import("@spotultra/server-core").ComparisonSemantics;
  readonly member: string;
  readonly compare: CompareMode;
  readonly applied: "filter" | "after-reading";
  readonly filter?: { readonly input: string; readonly with?: readonly { readonly input: string; readonly value: JsonValue }[] };
  readonly value?: JsonValue;
  readonly mapped_from?: JsonValue;
  readonly group?: { readonly operator: "all_of" | "$or"; readonly of: readonly SetCondition[] };
  readonly branches?: readonly (readonly SetCondition[])[];
  readonly same_id?: true;
  readonly coalesce?: readonly string[];
  readonly tests?: readonly ConditionTest[];
  readonly or_absent?: true;
  readonly alternatives?: ConditionAlternatives;
  readonly match?: Readonly<Record<string, JsonValue>>;
  readonly resource_step?: string;
  readonly resource_operation?: string;
  readonly token?: string;
  readonly child?: ChildCondition;
  readonly ref: string;
}

interface ConditionAlternatives {
  readonly operator: string;
  readonly of: readonly SetCondition[];
}

interface ChildCondition {
  readonly count?: SetCondition;
  readonly distinct_by?: string;
  readonly distinct_compare?: CompareMode;
  readonly latest_tie_compare?: CompareMode;
  readonly latest?: import("@spotultra/server-core").ChildOrdering;
  readonly coverage?: import("@spotultra/server-core").ChildCoverage;
  readonly none?: true;
  readonly step: string;
  readonly operation: string;
  readonly records: string;
  readonly where: readonly SetCondition[];
}

export interface ContextBinding {
  readonly kind: "context";
  readonly ref: string;
  readonly at?: readonly number[];
  readonly suffix?: string;
}

export interface DefaultedBinding {
  readonly kind: "defaulted";
  readonly value: JsonValue;
  readonly lookups: readonly ElementLookup[];
  readonly identity_from: string;
  readonly parts: readonly DefaultPart[];
  readonly separator: string;
  readonly when?: DefaultWhen;
}

export interface DefaultWhen {
  readonly ref: string;
  readonly resolved_by: string;
}

export type Binding =
  | { readonly kind: "value"; readonly value: JsonValue }
  | ({ readonly kind: "select" } & SelectSpec)
  | { readonly kind: "set"; readonly step: string; readonly where: readonly SetCondition[]; readonly files?: FileSet }
  | { readonly kind: "each"; readonly elements: readonly SelectSpec[] }
  | { readonly kind: "elements"; readonly value: JsonValue; readonly lookups: readonly ElementLookup[] }
  | { readonly kind: "joined"; readonly parts: readonly string[]; readonly separator: string }
  | DefaultedBinding
  | { readonly kind: "searched"; readonly step: string; readonly first_value?: string }
  | { readonly kind: "same_as"; readonly ref: string }
  | { readonly kind: "from_record"; readonly set: string; readonly member: string }
  | { readonly kind: "hand_over"; readonly step: string; readonly returns: string; readonly state?: JobState; readonly carries?: readonly ContentCarry[] }
  | { readonly kind: "same_record"; readonly anchor: string; readonly record_member: string; readonly allowed?: number }
  | ContextBinding
  | { readonly kind: "token"; readonly token: string }
  | ({ readonly kind: "file" } & FileUse)
  | { readonly kind: "files"; readonly files: readonly FileUse[] }
  | { readonly kind: "record_member"; readonly member: string }
  | { readonly kind: "runtime"; readonly handled_by: string };

export interface Question {
  readonly lookup?: SelectSpec;
  readonly ref: string;
  readonly kind: ValueKind | "choice" | "condition";
  readonly ask: string;
  readonly why: string;
  readonly guidance?: string;
  readonly note?: string;
  readonly answer_forms: JsonObject;
  readonly facts?: JsonObject;
}

export type MemberForms = Pick<Question, "ask" | "answer_forms">;

export interface Blocked {
  readonly ref: string;
  readonly reason: string;
  readonly detail: string;
}

export interface PlanInput {
  readonly ref: string;
  readonly step: string;
  readonly member: string;
  readonly kind: ValueKind;
  readonly required: boolean;
  readonly state: InputState;
  readonly binding?: Binding;
  readonly answered?: true;
  readonly mapped_from?: JsonValue;
  readonly shown_as?: string;
  readonly deprecated?: MemberDeprecation;
  readonly unchecked?: UncheckedValue;
  readonly fallback?: Question;
  readonly absent?: readonly (readonly number[])[];
}

export interface Remedy {
  readonly says: string;
  readonly members: readonly string[];
}

export interface UncheckedValue {
  readonly lists: readonly string[];
}

export interface LookupAdvice extends UncheckedValue {
  readonly remedy: Remedy;
}

export interface ProposedBinding {
  readonly ref: string;
  readonly step: string;
  readonly returns: string;
  readonly list?: string;
  readonly override?: { readonly match: readonly string[]; readonly id?: string };
  readonly content?: { readonly from: string; readonly instead: readonly string[] };
}

export interface UnopenedChoice {
  readonly ref: string;
  readonly step: string;
  readonly selected_by?: string;
  readonly branches: readonly JsonValue[];
  readonly members: readonly string[];
}

interface OptionalInput {
  readonly ref: string;
  readonly kind: ValueKind;
  readonly match?: readonly string[];
  readonly id?: string;
  readonly from_record?: readonly { readonly set: string; readonly members: readonly string[] }[];
  readonly values?: readonly JsonValue[];
  readonly meanings?: Readonly<Record<string, readonly string[]>>;
  readonly instruction?: string;
}

export interface PlanKin {
  readonly group: string;
  readonly resource: string;
  readonly operation: string;
  readonly name: string;
  readonly list: string;
  readonly also_reads?: readonly string[];
  readonly writes: readonly string[];
  readonly unavailable?: string;
}

export type ReaderKind = "record" | "list";

export interface ParentReader {
  readonly operation: string;
  readonly input: string;
  readonly kind: ReaderKind;
  readonly records?: string;
  readonly paging?: Paging;
}

export interface UnlistedProbe extends ParentReader {
  readonly name: string;
}

export interface PlanStep {
  readonly key: string;
  readonly operation: string;
  readonly name: string;
  readonly effect: StepEffect;
  readonly role: StepRole;
  readonly serves?: string;
  readonly source?: IdentitySource;
  readonly list?: ListEntry;
  readonly repeat?: string;
  readonly condition_match?: SelectSpec;
  readonly in_kind?: readonly PlanKin[];
  readonly if_unlisted?: readonly UnlistedProbe[];
  readonly own?: readonly OwnList[];
  readonly held?: string;
  readonly at?: readonly number[];
  readonly after: readonly string[];
}

export interface OwnSource extends IdentitySource {
  readonly key: readonly string[] | null;
  readonly label: string | null;
}

export interface OwnPlace {
  readonly ref: string;
  readonly key: string;
  readonly name?: string;
  readonly list: ListEntry;
}

export interface OwnList extends OwnPlace {
  readonly source: OwnSource;
  readonly where: readonly SetCondition[];
}

export interface WrittenList {
  readonly ref: string;
  readonly members: readonly string[];
  readonly optional?: readonly string[];
  readonly by_value?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  readonly files?: readonly string[];
  readonly definition?: number;
  readonly carried_in?: string;
  readonly replaces?: true;
}

export type DefinitionCase = "create" | "update";

export interface PlannedDefinition {
  readonly id: number;
  readonly input: string;
  readonly definition: ItemDefinition | ItemDefinitionFailure;
  readonly cases: readonly DefinitionCase[];
}

export interface ReadConditions {
  readonly ref: string;
  readonly step: string;
  readonly conditions_in: string;
  readonly on_request?: true;
}

export interface FollowUp {
  readonly step: string;
  readonly operation: string;
  readonly state_operation: string;
  readonly result_operation: string;
  readonly result_context: readonly { readonly input: string; readonly from_producer: string }[];
  readonly evidence: string;
}

export interface PlannedOperation {
  readonly id: string;
  readonly contract_sha256: string;
  readonly lifecycle_sha256?: string;
  readonly value_source_sha256: string;
}

export interface SetRelation {
  readonly ancestors?: readonly string[];
  readonly parent: string;
  readonly child: string;
  readonly pairs?: readonly { readonly parent: string; readonly child: string }[];
}

export interface PlanSet {
  readonly after?: readonly string[];
  readonly collections?: readonly string[];
  readonly sources?: Readonly<Record<string, string>>;
  readonly source_ref?: string;
  readonly relations?: readonly SetRelation[];
  readonly ref: string;
  readonly step: string;
  readonly fills: boolean;
  readonly outer?: string;
  readonly ancestors?: readonly string[];
  readonly once?: readonly string[];
}

export interface Plan {
  readonly goal: Goal;
  readonly answers: Readonly<Record<string, Answer>>;
  readonly steps: readonly PlanStep[];
  readonly inputs: readonly PlanInput[];
  readonly questions: readonly Question[];
  readonly blocked: readonly Blocked[];
  readonly secret_inputs: readonly SecretInput[];
  readonly proposed: readonly ProposedBinding[];
  readonly optional: readonly OptionalInput[];
  readonly unopened: readonly UnopenedChoice[];
  readonly if_omitted: Readonly<Record<string, JsonObject>>;
  readonly refused: Readonly<Record<string, JsonObject>>;
  readonly by_job: Readonly<Record<string, JsonObject>>;
  readonly exclusive: readonly (readonly string[])[];
  readonly lists: Readonly<Record<string, JsonObject>>;
  readonly shown_lists: readonly string[];
  readonly expanded?: Readonly<Record<string, Readonly<Record<string, JsonObject>>>>;
  readonly read_conditions: readonly ReadConditions[];
  readonly written_lists: readonly WrittenList[];
  readonly definitions: readonly PlannedDefinition[];
  readonly without_content: readonly string[];
  readonly set?: PlanSet;
  readonly sets?: readonly PlanSet[];
  readonly follow_ups: readonly FollowUp[];
  readonly unused?: readonly string[];
  readonly operations: readonly PlannedOperation[];
  readonly rules_sha256: string;
  readonly runnable: boolean;
  readonly plan_sha256: string;
}

export interface PlanningOperation {
  readonly id: string;
  readonly plane: string;
  readonly reference_id: string;
  readonly path: string;
  readonly name: string;
  readonly summary: string;
  readonly effect: StepEffect;
  readonly contract_sha256: string;
  readonly lifecycle_sha256?: string;
  readonly retired?: string;
  readonly deprecated?: string;
}

export interface ValueViolation {
  readonly code: string;
  readonly bound?: string;
  readonly at?: string;
  readonly expected?: string;
  readonly withheld?: boolean;
}

export interface Fitted {
  readonly value: JsonValue;
  readonly read?: JsonValue;
  readonly from?: string;
  readonly to?: string;
  readonly misfit?: boolean;
}

interface RequiredGroup {
  readonly address: string;
  readonly always: boolean;
}

interface MemberGroup {
  readonly addresses: readonly string[];
  readonly choose: GroupRule;
}

export interface MemberNeed {
  readonly part: string;
  readonly when?: { readonly member: string; readonly values: readonly JsonValue[] };
}

export interface DeclaredScope {
  readonly member: string;
  readonly values: readonly JsonValue[];
}

export type ChoiceScope =
  | { readonly state: "applies" }
  | { readonly state: "undecided" }
  | { readonly state: "outside"; readonly outside: readonly string[] };

export interface TakenValue {
  readonly type: string;
  readonly format?: string;
  readonly items?: TakenValue;
  readonly max_length?: number;
}

export interface PlanningForm {
  readonly slot_keys: ReadonlySet<string>;
  readonly server_keys: ReadonlySet<string>;
  readonly required_groups?: readonly RequiredGroup[];
  readonly member_groups?: readonly MemberGroup[];
  need?(member: string): MemberNeed | undefined;
  violations?(member: string, value: JsonValue): readonly ValueViolation[];
  itemViolations?(member: string, value: JsonValue): readonly ValueViolation[];
  elementViolations?(member: string, value: JsonValue): readonly ValueViolation[];
  taken?(member: string): TakenValue | undefined;
  secret?(member: string, value: JsonValue): boolean;
  secretInput?(member: string): string | undefined;
  longText?(member: string): boolean;
  takesArray?(member: string): boolean;
  fileBytes?(member: string): boolean;
  fit?(member: string, value: JsonValue): Fitted;
  readonly accepted_only?: boolean;
  readonly run_parameters?: RunParameters;
  readonly selectable?: readonly string[];
  standIn?(member: string): JsonValue | undefined;
  credential?(member: string): string | undefined;
  credentialInstruction?(member: string): string | undefined;
  sqlToken?(member: string): { readonly marker: string; readonly says: string; readonly sets?: readonly { readonly member: string; readonly value: JsonValue }[]; readonly absent?: readonly string[]; readonly present?: readonly string[] } | undefined;
  instruction?(member: string): string | undefined;
  deprecated?(member: string): MemberDeprecation | undefined;
  scopeDepth?(member: string): number;
  scope?(member: string, read: (member: string) => JsonValue | undefined): ChoiceScope | undefined;
  declaredScope?(member: string): DeclaredScope | undefined;
}

export interface RehearsalEntry {
  readonly member: string;
  readonly value: unknown;
}

export interface RehearsalRefusal {
  readonly says: string;
  readonly member?: string;
}

export interface PlanningCorpus {
  rehearse?(operation: string, entries: readonly RehearsalEntry[], substituted: readonly string[], placed: readonly string[]): Promise<RehearsalRefusal | undefined>;
  readonly layer: ValueSourceLayer;
  readonly kin: KinLayer;
  operation(id: string): PlanningOperation | undefined;
  valueSource(id: string): LoadedValueSource | ValueSourceFailure | undefined;
  enumValues(ref: number): Promise<readonly JsonValue[]>;
  enumChoices(ref: number): Promise<EnumChoices>;
  itemDefinition(ref: number): Promise<ItemDefinition | ItemDefinitionFailure>;
  form(id: string): Promise<PlanningForm>;
  results(producer: string): readonly Omit<FollowUp, "step" | "operation">[];
  readers(source: { readonly operation: string; readonly records: string }): readonly ParentReader[];
  lookupEnabled(operation: string): Promise<boolean>;
}

export class PlanRefusal extends ApiOperationsError {}

export interface RefusedAnswer {
  readonly refs: readonly string[];
  readonly says: string;
  readonly facts: JsonObject;
  readonly rests_on?: string;
}

export class AnswerRefusal extends PlanRefusal {
  constructor(code: string, message: string, readonly answer: RefusedAnswer, details: JsonObject) {
    super(code, message, details);
  }
}
