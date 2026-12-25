import type { KinDeclaration } from "./kin.js";
import type { JsonValue } from "../shared/json.js";
import { isArrayMember } from "./addresses.js";
import { KEYS } from "./config.js";

export type ValueKind = "identity" | "fixed_values" | "person" | "same_record" | "option" | "runtime" | "gap" | "from_inputs";

export type ListScope = "tenant" | "caller";

export type PagingMode = "continuation" | "offset" | "none" | "first-page-only";

export type CompareMode = "identity" | "fixed_values" | "value" | "date" | "number" | "child_list";

export type AppliedMode = "filter" | "after-reading";

export type AbsenceRule = "fallback" | "branch-required" | "my-workspace" | "resolve-independently";

export type MatchAbsenceRule = "search-each";

export type ChoiceRule = "exactly_one" | "at_least_one" | "at_most_one";

export type BranchOwnership = "person_owned" | "derived";

export type ManyFill = "either" | "named";

type AcceptsFrom = "person" | "gap";

export type ChoiceApplies = "always" | "when-present";

export type ShapeTypeName = "text" | "boolean" | "integer" | "positive" | "several" | "plural" | "json" | "scalar" | "pattern" | "list" | "distinct" | "object" | "vocabulary" | "one_of" | "keys_of" | "nullable" | "map" | "constant";

export interface Paging {
  readonly by: PagingMode;
  readonly uri?: string;
  readonly token?: string;
  readonly token_query_parameter?: string;
  readonly token_body_member?: string;
  readonly top?: string;
  readonly skip?: string;
  readonly page_size?: number;
  readonly next?: string;
}

interface StateBinding {
  readonly input: string;
  readonly from_producer: string;
}

interface StateResult {
  readonly operation: string;
  readonly context: readonly StateBinding[];
  readonly evidence: string;
}

export interface JobState {
  readonly operation: string;
  readonly context: readonly StateBinding[];
  readonly result?: StateResult;
  readonly member: string;
  readonly pending: readonly JsonValue[];
  readonly succeeded: readonly JsonValue[];
  readonly failed: readonly JsonValue[];
  readonly evidence: string;
  readonly basis?: string;
}

type UnboundReason = "producer-path-differs" | "not-in-path";

export interface HandOver {
  readonly operation: string;
  readonly returns: string;
  readonly state?: JobState;
  readonly context?: readonly StateBinding[];
  readonly unbound?: readonly { readonly input: string; readonly why: UnboundReason }[];
  readonly basis?: string;
  readonly reason?: string;
}

interface HeldRecords {
  readonly operation: string;
  readonly records: string;
  readonly identity: string;
  readonly name?: string | null;
  readonly context?: readonly StateBinding[];
  readonly basis?: string;
  readonly reason?: string;
}

interface ContextBindingMembers {
  readonly input: string;
  readonly from?: string;
  readonly from_member?: string;
  readonly value?: JsonValue;
  readonly fallback?: string;
  readonly suffix?: string;
  readonly from_condition?: string;
}

type ContextBinding = ContextBindingMembers & ({ readonly from_match?: undefined; readonly when_absent?: AbsenceRule; readonly first_value?: undefined } | { readonly from_match: string; readonly when_absent: AbsenceRule | MatchAbsenceRule; readonly first_value?: undefined } | { readonly from_match: string; readonly when_absent: MatchAbsenceRule; readonly first_value: string });

interface SelectBy {
  readonly member: string;
  readonly enum_ref: number;
  readonly filter: string;
}

interface RecordMatch {
  readonly record_member: string;
  readonly equals: string;
}

export interface MatchFilter {
  readonly input: string;
  readonly between: string;
  readonly after: string;
  readonly escape: readonly { readonly text: string; readonly as: string }[];
  readonly join: string;
  readonly basis: string;
}

export interface Lookup {
  readonly by: string;
  readonly sources: Readonly<Record<string, IdentitySource>>;
}

export interface SourceLookup {
  readonly source: IdentitySource;
}

export interface AnyOfLookup {
  readonly any_of: readonly IdentitySource[];
}

export interface UrlIdentityPart {
  readonly member: string;
  readonly url_path_from: number;
  readonly url_scheme: string;
  readonly match_tail?: boolean;
}

export interface PathIdentityPart {
  readonly member: string;
  readonly path_from: number;
  readonly match_tail?: boolean;
}

export type IdentityPart = UrlIdentityPart | PathIdentityPart;

export interface FromInputsSource {
  readonly parts: readonly string[];
  readonly separator: string;
}

export interface LiteralPart {
  readonly literal: string;
}

export interface FieldPart {
  readonly field: string;
  readonly optional?: boolean;
}

export type DefaultPart = string | LiteralPart | FieldPart;

export interface PersonDefault {
  readonly when?: { readonly member: string; readonly resolved_by: string };
  readonly record: { readonly source: IdentitySource; readonly identity_from: string };
  readonly parts: readonly DefaultPart[];
  readonly separator: string;
}

export interface IdentitySource {
  readonly operation: string;
  readonly collection: string;
  readonly scope: ListScope;
  readonly records: string;
  readonly identity: string;
  readonly name: string | null;
  readonly match_on: readonly string[];
  readonly paging: Paging;
  readonly handed_over_by?: readonly HandOver[];
  readonly held_by?: readonly HeldRecords[];
  readonly context?: readonly ContextBinding[];
  readonly select_by?: readonly SelectBy[];
  readonly match?: readonly RecordMatch[];
  readonly scope_limitation?: string;
  readonly match_filter?: MatchFilter;
  readonly composed?: ComposedIdentity;
  readonly identity_part?: IdentityPart;
  readonly basis?: string;
}

interface ComposedIdentity {
  readonly parts: readonly string[];
  readonly separator: string;
}

interface GapResource {
  readonly gap: string;
  readonly basis: string;
  readonly lookup?: Lookup;
}

export interface FixedSource {
  readonly enum_ref?: number;
  readonly values?: readonly JsonValue[];
  readonly fixed_value?: JsonValue;
  readonly applies_to?: "items";
}

export interface RuntimeSource {
  readonly handled_by: string;
  readonly produced_by?: string;
  readonly returns?: string;
  readonly state?: JobState;
  readonly context?: readonly ContextBinding[];
}

export interface SameRecordSource {
  readonly input: string;
  readonly record_member: string;
  readonly when_anchor_absent?: "omit" | { readonly value: JsonValue };
  readonly allowed?: { readonly enum_ref: number };
}

export interface ManyInput {
  readonly element: string;
  readonly fill: ManyFill;
  readonly max_items?: number;
  readonly max_items_basis?: string;
  readonly max_items_evidence?: string;
  readonly max_items_shared_with?: readonly string[];
}

export interface RecordRequirement {
  readonly member: string;
  readonly values: readonly JsonValue[];
}

export interface RecordRules {
  readonly requires?: readonly RecordRequirement[];
  readonly excludes?: readonly RecordRequirement[];
  readonly basis: string;
  readonly reason: string;
}

interface SignInName {
  readonly for: string;
  readonly operations: readonly string[];
  readonly basis: string;
}

export interface ContentCarry {
  readonly input: string;
  readonly from_producer: string;
}

export interface Encoded {
  readonly as: string;
  readonly when: { readonly member: string; readonly values: readonly string[] };
}

interface Accepts {
  readonly form: string;
  readonly from: AcceptsFrom;
  readonly when?: string;
  readonly gap?: string;
}

interface PersonForm {
  readonly evidence: string;
  readonly named?: string;
}

export interface OmittedValue {
  readonly value: JsonValue;
  readonly basis: string;
  readonly evidence: string;
}

export interface OmittedFrom {
  readonly from: string;
  readonly basis: string;
  readonly evidence: string;
}

export interface OmittedEffect {
  readonly effect: string;
  readonly basis: string;
  readonly evidence: string;
}

export interface OmissionUndocumented {
  readonly documented: false;
  readonly basis: string;
}

export type Omission = OmittedValue | OmittedFrom | OmittedEffect | OmissionUndocumented;

export interface ValueMember {
  readonly member: string;
  readonly required: boolean;
  readonly kind: ValueKind;
  readonly source?: IdentitySource | FixedSource | RuntimeSource | SameRecordSource | FromInputsSource;
  readonly basis: string;
  readonly reason?: string;
  readonly many?: ManyInput;
  readonly records?: RecordRules;
  readonly accepts?: readonly Accepts[];
  readonly existing?: string;
  readonly form?: PersonForm;
  readonly encoded?: Encoded;
  readonly qualifies?: readonly string[];
  readonly gap?: string;
  readonly lookup?: Lookup | SourceLookup | AnyOfLookup;
  readonly default?: PersonDefault;
  readonly sign_in_name?: SignInName;
  readonly alone?: readonly JsonValue[];
  readonly meanings?: Readonly<Record<string, readonly string[]>>;
  readonly if_omitted?: Omission;
}

interface ConditionFilter {
  readonly input: string;
  readonly with?: readonly { readonly input: string; readonly value: JsonValue }[];
}

export interface ComparisonSemantics {
  readonly quantity: string;
  readonly unit: string;
  readonly semantics: string;
  readonly precision: string;
}

export interface ChildOrdering {
  readonly member: string;
  readonly basis: string;
  readonly newest_first?: boolean;
  readonly includes_newest?: boolean;
  readonly tie_breaker?: string;
  readonly tie_direction?: "ascending" | "descending";
}

export interface ChildCoverage {
  readonly complete_below?: number;
  readonly retained_from?: string;
  readonly complete: boolean;
  readonly basis: string;
}

export interface ChildList {
  readonly ordering?: ChildOrdering;
  readonly coverage?: ChildCoverage;
  readonly operation: string;
  readonly records: string;
  readonly context: readonly ContextBinding[];
}

export interface ListCondition {
  readonly comparison?: ComparisonSemantics;
  readonly member: string;
  readonly compare: CompareMode;
  readonly applied: AppliedMode;
  readonly resource?: IdentitySource | GapResource;
  readonly child?: ChildList;
  readonly enum_ref?: number;
  readonly values?: readonly JsonValue[];
  readonly meanings?: Readonly<Record<string, readonly string[]>>;
  readonly filter?: ConditionFilter;
  readonly lookup?: SourceLookup;
  readonly basis?: string;
  readonly reason?: string;
}

interface ListReach {
  readonly input: string;
  readonly default: JsonValue;
  readonly default_basis: string;
  readonly whole_list: string;
  readonly evidence: string;
  readonly basis: string;
}

export interface ListEntry {
  readonly in_kind?: readonly KinDeclaration[];
  readonly records: string;
  readonly scope: ListScope;
  readonly paging: Paging;
  readonly show: readonly string[];
  readonly conditions: readonly ListCondition[];
  readonly reach?: readonly ListReach[];
  readonly key?: readonly string[] | null;
  readonly own_id?: readonly string[];
  readonly name?: string | null;
  readonly match_on?: readonly string[];
  readonly restates?: readonly RestatedInput[];
}

export interface RestatedInput {
  readonly member: string;
  readonly input: string;
}

interface ChoiceBranch {
  readonly name?: string;
  readonly value?: string | number | boolean;
  readonly members: readonly string[];
  readonly required: readonly string[];
}

export interface ChoiceScopeRule {
  readonly member: string;
  readonly values: readonly string[];
}

export interface Choice {
  readonly at: string;
  readonly choose: ChoiceRule;
  readonly applies: ChoiceApplies;
  readonly selected_by: "presence" | { readonly member: string; readonly ownership: BranchOwnership };
  readonly branches: readonly ChoiceBranch[];
  readonly basis: string;
  readonly reason?: string;
  readonly scope?: ChoiceScopeRule;
}

export interface ValueSourceDocument {
  readonly document: string;
  readonly plane: string;
  readonly spotultra_id: string;
  readonly rules: string;
  readonly members: readonly ValueMember[];
  readonly lists?: readonly ListEntry[];
  readonly choices?: readonly Choice[];
  readonly content?: readonly ContentEntry[];
  readonly service_refusals?: readonly ServiceRefusal[];
}

interface ServiceRefusal {
  readonly member: string;
  readonly values: readonly (string | number | boolean)[];
  readonly http_status: number;
  readonly error_code: string;
  readonly correction: string;
  readonly evidence?: string;
}

interface ContentEntry {
  readonly input: string;
  readonly definition_ref?: number;
  readonly replaces?: true;
  readonly handed_over_by: readonly { readonly operation: string; readonly returns: string; readonly carries?: readonly ContentCarry[] }[];
}

export interface ValueSourceFailure {
  readonly invalidInKind?: boolean;
  readonly id: string;
  readonly file: string;
  readonly problem: string;
}

export interface LoadedValueSource {
  readonly id: string;
  readonly file: string;
  readonly sha256: string;
  readonly document: ValueSourceDocument;
}

export type ValueSourceStatus = "available" | "degraded" | "unavailable";

export interface ValueSourceLayer {
  readonly status: ValueSourceStatus;
  readonly code?: string;
  readonly reason?: string;
  readonly rules_file?: string;
  readonly rules_sha256?: string;
  readonly failures: readonly ValueSourceFailure[];
  operation(id: string): LoadedValueSource | ValueSourceFailure | undefined;
}

export function isSourceLookup(lookup: Lookup | SourceLookup | AnyOfLookup): lookup is SourceLookup {
  return KEYS.source in lookup;
}

export function isAnyOfLookup(lookup: Lookup | SourceLookup | AnyOfLookup): lookup is AnyOfLookup {
  return KEYS.any_of in lookup;
}

export function isLiteralPart(part: DefaultPart): part is LiteralPart {
  return typeof part !== "string" && KEYS.literal in part;
}

export function isFieldPart(part: DefaultPart): part is FieldPart {
  return typeof part !== "string" && KEYS.field in part;
}

export function isPathIdentityPart(part: IdentityPart): part is PathIdentityPart {
  return KEYS.path_from in part;
}

export function isGapResource(resource: IdentitySource | GapResource | undefined): resource is GapResource {
  return resource !== undefined && KEYS.gap in resource;
}

export function isIdentitySource(source: ValueMember["source"]): source is IdentitySource {
  return source !== undefined && KEYS.operation in source && KEYS.records in source;
}

export function isOmittedValue(statement: Omission): statement is OmittedValue {
  return KEYS.value in statement;
}

export function isOmittedFrom(statement: Omission): statement is OmittedFrom {
  return KEYS.from in statement;
}

export function isOmittedEffect(statement: Omission): statement is OmittedEffect {
  return KEYS.effect in statement;
}

export function takesList(member: ValueMember): boolean {
  return member[KEYS.many] !== undefined || isArrayMember(member[KEYS.member]);
}

export function isChildList(source: IdentitySource | ChildList): source is ChildList {
  return !(KEYS.identity in source);
}

export function isLoaded(entry: LoadedValueSource | ValueSourceFailure | undefined): entry is LoadedValueSource {
  return entry !== undefined && "document" in entry;
}
