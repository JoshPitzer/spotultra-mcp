import { conditionToken, conditionSelection, matchNamed } from "./identity-inputs.js";
import { ref } from "./step-context.js";
import { KEYS, canonicalJson, compareModes, interleave, isArrayMember, isGapResource, isObject, shortMember, type ChildList, type IdentitySource, type JsonValue, type ListCondition, type ListEntry, type Lookup } from "@spotultra/server-core";
import { appliedModes, bindings, roles, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { Binding, PlanningCorpus, SelectSpec, SetCondition } from "./types.js";
import { countRange, expressionBranches, fieldOperand, excludesValues, formsFor, fragmentOperatorsFor, parseAbsent, parseChild, parseFragment, parseTests, parseValues, takesOperators, valueOperatorsFor } from "./where.js";
import { blank, fittingValues, mapAllowedValue, sameWritten } from "./words.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanFeedback } from "./build-state.js";
import { matchOf } from "./element-answers.js";
import { conditionKey, inChildList, fragmentOperators, perRecord, arrayOf, resourceSteps, comparisonsCompatible } from "./condition-facts.js";
import type { Beside, SupplierQueue } from "./build-types.js";

const { errors, limits, refs, texts, words } = planningConfig;
const reasons = errors.reasons;

function singleRecord(stated: JsonValue, resource: ListCondition["resource"]): boolean {
  if (matchOf(stated) !== undefined) return true;
  if (!isObject(stated) || resource === undefined || isGapResource(resource)) return false;
  const named = matchNamed(resource);
  return Object.keys(stated).every((key) => named.has(key));
}

export class PlanConditions {
  private readonly _conditionMatches = new Map<string, SelectSpec>();

  get conditionMatches(): ReadonlyMap<string, SelectSpec> { return this._conditionMatches; }

  constructor(private readonly corpus: Pick<PlanningCorpus, "lookupEnabled">, private readonly catalog: Pick<PlanCatalog, "allowedValues" | "childList" | "listOf" | "offerable">, private readonly forms: Pick<PlanForms, "conditionQuestion" | "memberLabel" | "offeredValues">, private readonly answers: Pick<PlanAnswers, "answer" | "peek">, private readonly feedback: Pick<PlanFeedback, "ask" | "block">, private readonly suppliers: SupplierQueue) {}

  async conditions(setRef: string, offered: readonly ListCondition[], list: ListEntry | undefined, where: Readonly<Record<string, JsonValue>>, depth: number, child: boolean, consumer?: string): Promise<SetCondition[]> {
    if (depth > limits.max_depth) formInvalid(setRef, reasons.where_expression);
    const available = new Map(offered.map((condition) => [conditionKey(list!, condition), condition]));
    const result: SetCondition[] = [];
    for (const [name, raw] of Object.entries(where)) {
      if (name === "$or") {
        if (available.has(name) && !Array.isArray(raw)) formInvalid(setRef, reasons.where_expression);
        if (!Array.isArray(raw) || raw.length < planningConfig.where.groups.minimum) formInvalid(setRef, reasons.where_group);
        const branches: SetCondition[][] = [];
        for (const [index, branch] of raw.entries()) {
          if (!isObject(branch) || Object.keys(branch).length === 0) formInvalid(setRef, reasons.where_group);
          branches.push(await this.conditions(ref(setRef, name + String(index)), offered, list, branch as Readonly<Record<string, JsonValue>>, depth + 1, child, consumer ?? setRef));
        }
        result.push({ member: list![KEYS.records], compare: compareModes.value, applied: appliedModes["after-reading"], ref: ref(setRef, name), branches });
        continue;
      }
      if (name === planningConfig.where.groups.coalesce) {
        result.push(await this.coalesced(setRef, offered, list!, raw, depth, child, consumer));
        continue;
      }
      const condition = available.get(name) ?? offered.find((entry) => entry[KEYS.member] === name);
      if (condition === undefined) formInvalid(setRef, reasons.where_members + [...available].filter(([, entry]) => this.catalog.offerable(entry)).map(([key, entry]) => this.forms.memberLabel(key, entry)).join(texts.list_separator));
      const conditionRef = ref(setRef, refs.where_marker + name);
      result.push(await this.condition(setRef, conditionRef, condition, raw, depth, child, false, { list: list!, offered, where, ...(consumer === undefined ? {} : { consumer }) }));
    }
    if (expressionBranches(result) > limits.max_condition_branches) formInvalid(setRef, reasons.where_expression);
    for (const excluded of result.filter((entry) => excludesValues(entry.alternatives?.operator))) {
      const array = arrayOf(list!, excluded);
      const beside = array === undefined ? [] : result.filter((other) => other !== excluded && other.child === undefined && arrayOf(list!, other) === array);
      if (beside.length) formInvalid(excluded.ref, reasons.where_array_excluded + [excluded, ...beside].map((entry) => shortMember(list![KEYS.records], entry.member)).join(texts.list_separator));
    }
    return result;
  }

  private async lookupSource(conditionRef: string, lookup: Lookup, beside: Beside): Promise<IdentitySource> {
    const type = beside.offered.find((entry) => entry[KEYS.member] === lookup[KEYS.by]);
    const name = type === undefined ? shortMember(beside.list[KEYS.records], lookup[KEYS.by]) : conditionKey(beside.list, type);
    const kinds = Object.keys(lookup[KEYS.sources]).join(texts.list_separator);
    const stated = Object.hasOwn(beside.where, name) ? beside.where[name]! : undefined;
    const kind = type === undefined || stated === undefined || isObject(stated) || Array.isArray(stated) ? undefined : mapAllowedValue(stated, await this.catalog.allowedValues(type), type[KEYS.meanings]);
    if (kind === undefined) formInvalid(conditionRef, interleave(reasons.lookup_condition_kind, [name, kinds]));
    const source = Object.hasOwn(lookup[KEYS.sources], String(kind)) ? lookup[KEYS.sources][String(kind)] : undefined;
    if (source === undefined) formInvalid(conditionRef, interleave(reasons.lookup_no_list, [String(kind), kinds]));
    if (!await this.corpus.lookupEnabled(source[KEYS.operation])) formInvalid(conditionRef, interleave(reasons.lookup_not_enabled, [String(kind)]));
    return source;
  }

  private async condition(setRef: string, conditionRef: string, condition: ListCondition, raw: JsonValue, depth: number, child: boolean, element: boolean, beside: Beside): Promise<SetCondition> {
    const sent = { member: condition[KEYS.member], compare: condition[KEYS.compare], applied: condition[KEYS.applied], ref: conditionRef, ...(condition[KEYS.filter] === undefined ? {} : { filter: condition[KEYS.filter] }) };
    const read = { member: condition[KEYS.member], compare: condition[KEYS.compare], applied: appliedModes["after-reading"], ref: conditionRef };
    const base = { ...(element ? read : sent), ...(condition.comparison === undefined ? {} : { comparison: condition.comparison }) };
    const childList = condition[KEYS.child];
    if (childList !== undefined) return this.childCondition(beside.consumer ?? setRef, conditionRef, base, childList, raw, depth);
    const override = this.answers.answer(conditionRef);
    if (override?.token !== undefined) {
      return { ...base, ...conditionToken(conditionRef, override, condition, perRecord(condition)) };
    }
    const given = override?.match !== undefined ? { [refs.element_forms.match]: override.match } : override?.value ?? raw;
    if (depth > limits.max_depth) formInvalid(conditionRef, reasons.where_expression);
    if (isObject(given) && (Object.hasOwn(given, "all_of") || Object.hasOwn(given, "$or"))) {
      const operator = Object.hasOwn(given, "all_of") ? "all_of" : "$or";
      const branches = given[operator];
      if (operator === "all_of" && condition[KEYS.compare] !== compareModes.value || Object.keys(given).length !== 1 || !Array.isArray(branches) || branches.length < planningConfig.where.groups.minimum) formInvalid(conditionRef, reasons.where_group);
      const of: SetCondition[] = [];
      for (const [index, branch] of (branches as readonly JsonValue[]).entries()) of.push(await this.condition(setRef, ref(conditionRef, refs.element_marker + String(index)), condition, branch, depth + 1, child, false, beside));
      return { ...read, group: { operator, of } };
    }
    if (takesOperators(condition[KEYS.compare])) {
      const parsed = parseTests(given, conditionRef, condition[KEYS.compare]);
      const tests = parsed.tests?.map((test) => {
        const field = fieldOperand(test.operand);
        if (field === undefined) return test;
        const other = this.scalarField(beside.list, beside.offered, field, conditionRef);
        if (!comparisonsCompatible(condition, other)) formInvalid(conditionRef, reasons.where_expression);
        return { ...test, operand: { field: other[KEYS.member] } };
      });
      return { ...base, ...parsed, ...(tests === undefined ? {} : { tests }) };
    }
    const absent = parseAbsent(given, conditionRef, condition[KEYS.compare]);
    if (absent !== undefined) {
      if (element) formInvalid(conditionRef, reasons.where_absent);
      return { ...read, ...absent };
    }
    const several = parseValues(given, conditionRef, condition[KEYS.compare]);
    if (several !== undefined) {
      if (element) formInvalid(conditionRef, reasons.where_values + valueOperatorsFor(condition[KEYS.compare], !child).join(texts.list_separator));
      if (child && excludesValues(several.operator)) formInvalid(conditionRef, reasons.where_child_excluded);
      if (perRecord(condition)) formInvalid(conditionRef, reasons.where_per_record);
      const of: SetCondition[] = [];
      for (const [index, value] of several.values.entries()) of.push(await this.condition(setRef, ref(conditionRef, refs.element_marker + String(index)), condition, value, depth, child, true, beside));
      return { ...read, alternatives: { operator: several.operator, of } };
    }
    const fragment = fragmentOperators(condition).length ? parseFragment(given, conditionRef, condition[KEYS.compare]) : undefined;
    if (fragment !== undefined) {
      return { ...base, ...fragment };
    }
    const valueLookup = condition[KEYS.compare] === compareModes.value ? condition[KEYS.lookup] : undefined;
    if (valueLookup !== undefined && isObject(given)) return this.valueLookup(setRef, conditionRef, condition, valueLookup[KEYS.source], given, depth, beside, base);
    if (isObject(given) && fragmentOperatorsFor(condition[KEYS.compare]).length) formInvalid(conditionRef, reasons.where_whole);
    if (isObject(given) && condition[KEYS.compare] !== compareModes.identity) formInvalid(conditionRef, reasons.where_value + formsFor(condition[KEYS.compare]).join(texts.list_separator));
    if (condition[KEYS.compare] === compareModes.fixed_values) {
      const allowed = await this.catalog.allowedValues(condition);
      const shown = await this.forms.offeredValues(condition);
      const mapped = mapAllowedValue(given, allowed, condition[KEYS.meanings]);
      if (mapped === undefined) {
        const reason = fittingValues(given, allowed, condition[KEYS.meanings]).length > 1 ? "fits_several" : "fits_none";
        this.feedback.ask(this.forms.conditionQuestion(conditionRef, condition, given, allowed, reason, shown));
        return base;
      }
      return { ...base, value: mapped, ...(sameWritten(mapped, given) ? {} : { mapped_from: given }) };
    }
    if (condition[KEYS.compare] === compareModes.value) {
      if (blank(given)) formInvalid(conditionRef, reasons.where_blank);
      return { ...base, value: given };
    }
    const listed = condition[KEYS.resource];
    const lookup = listed !== undefined && isGapResource(listed) ? listed[KEYS.lookup] : undefined;
    const resource = lookup !== undefined && isObject(given) ? await this.lookupSource(conditionRef, lookup, beside) : listed;
    if (resource === undefined || isGapResource(resource)) {
      const gap = resource?.[KEYS.gap] ?? "";
      if (!gap.startsWith(words.external_gap_prefix) || typeof given !== "string") {
        this.feedback.block(conditionRef, condition[KEYS.compare], interleave(texts.blocked_resource_gap, [gap]));
        return base;
      }
      if (blank(given)) formInvalid(conditionRef, reasons.where_blank);
      return { ...base, value: given };
    }
    if (typeof given === "string") {
      if (blank(given)) formInvalid(conditionRef, reasons.where_blank);
      return { ...base, value: given };
    }
    return this.selected(setRef, conditionRef, condition, resource, given, depth, beside, base);
  }

  private selected(setRef: string, conditionRef: string, condition: ListCondition, source: IdentitySource, given: JsonValue, depth: number, beside: Beside, base: SetCondition, conditions?: Readonly<Record<string, Binding>>): SetCondition {
    const spec = conditionSelection(conditionRef, given, source, condition, (entry) => this.catalog.listOf(entry));
    this._conditionMatches.set(conditionRef, spec);
    this.suppliers.defer({ ref: conditionRef, consumer: beside.consumer ?? setRef, depth: depth + 1, kind: valueKinds.identity, source, role: roles.condition, ...(conditions === undefined ? {} : { conditions }) });
    return { ...base, resource_step: spec.step, match: Object.fromEntries(Object.entries(spec.match ?? {}).map(([member, value]) => [shortMember(source[KEYS.records], member), value])) };
  }

  private valueLookup(setRef: string, conditionRef: string, condition: ListCondition, source: IdentitySource, given: JsonValue, depth: number, beside: Beside, base: SetCondition): SetCondition {
    const records = beside.list[KEYS.records];
    const needed = (source[KEYS.context] ?? []).map((binding) => binding[KEYS.from_condition]).filter((member): member is string => member !== undefined);
    const unavailable = (): never => formInvalid(conditionRef, interleave(reasons.condition_lookup_unavailable, [needed.map((entry) => shortMember(records, entry)).join(texts.list_separator)]));
    const conditions: Record<string, Binding> = {};
    for (const member of needed) {
      const sibling = beside.offered.find((entry) => entry[KEYS.member] === member);
      const name = sibling === undefined ? undefined : conditionKey(beside.list, sibling);
      const stated = name === undefined ? undefined : beside.where[name];
      if (name === undefined || stated === undefined) return unavailable();
      const siblingRef = ref(setRef, refs.where_marker + name);
      const override = this.answers.peek(siblingRef);
      if (typeof override?.value === "string" || override?.value === undefined && typeof stated === "string") { conditions[member] = { kind: bindings.value, value: override?.value ?? stated }; continue; }
      if (override?.token === undefined && override?.match === undefined && !singleRecord(override?.value ?? stated, sibling?.[KEYS.resource])) return unavailable();
      conditions[member] = { kind: bindings.context, ref: siblingRef };
    }
    return this.selected(setRef, conditionRef, condition, source, given, depth, beside, base, conditions);
  }

  private async childCondition(setRef: string, conditionRef: string, base: SetCondition, child: ChildList, raw: JsonValue, depth: number): Promise<SetCondition> {
    const list = this.catalog.childList(child);
    if (list === undefined) {
      this.feedback.block(conditionRef, base.compare, interleave(texts.blocked_child_list, [child[KEYS.operation]]));
      return base;
    }
    if (!child[KEYS.context].some((binding) => binding[KEYS.from_member] !== undefined)) {
      this.feedback.block(conditionRef, base.compare, interleave(texts.blocked_child_unbound, [child[KEYS.operation]]));
      return base;
    }
    const offered = list[KEYS.conditions].filter(inChildList);
    let inner: { none: boolean; where: Readonly<Record<string, JsonValue>> };
    let count: SetCondition | undefined;
    let distinct: string | undefined;
    let distinctCompare: ListCondition["compare"] | undefined;
    let latest: ChildList["ordering"];
    let latestTieCompare: ListCondition["compare"] | undefined;
    if (isObject(raw) && (Object.hasOwn(raw, planningConfig.where.syntax.count) || Object.hasOwn(raw, planningConfig.where.syntax.latest))) {
      if (Object.keys(raw).length !== 1) formInvalid(conditionRef, reasons.where_count);
      const spec = raw.count_where ?? raw.latest_where;
      if (!isObject(spec) || !isObject(spec.where)) formInvalid(conditionRef, reasons.where_count);
      inner = { none: false, where: spec.where as Readonly<Record<string, JsonValue>> };
      if (Object.hasOwn(raw, planningConfig.where.syntax.count)) {
        if (Object.keys(spec).some((key) => ![planningConfig.where.syntax.where, planningConfig.where.syntax.threshold, planningConfig.where.syntax.distinct].includes(key)) || !isObject(spec.count)) formInvalid(conditionRef, reasons.where_count);
        const parsed = parseTests(spec.count as JsonValue, conditionRef, compareModes.number);
        if (parsed.or_absent || parsed.tests?.some((test) => typeof test.operand !== "number" || !Number.isInteger(test.operand) || test.operand < 0)) formInvalid(conditionRef, reasons.where_count);
        count = { ...base, compare: compareModes.number, ...parsed };
        if (countRange(count, 0, Number.POSITIVE_INFINITY) === false) formInvalid(conditionRef, reasons.where_interval);
        if (spec.distinct_by !== undefined) {
          if (typeof spec.distinct_by !== "string") formInvalid(conditionRef, reasons.where_count);
          const field = this.scalarField(list, list[KEYS.conditions], spec.distinct_by as string, conditionRef);
          distinct = field[KEYS.member];
          distinctCompare = field[KEYS.compare];
        }
      } else {
        latest = child.ordering;
        if (Object.keys(spec).length !== 1 || Object.keys(inner.where).length === 0 || latest === undefined || !latest.basis) formInvalid(conditionRef, reasons.where_latest);
        const order = this.scalarField(list, offered, latest!.member, conditionRef);
        if (order[KEYS.compare] !== compareModes.date) formInvalid(conditionRef, reasons.where_latest);
        if (latest!.tie_breaker !== undefined) {
          const tie = this.scalarField(list, list[KEYS.conditions], latest!.tie_breaker!, conditionRef);
          latestTieCompare = tie[KEYS.compare];
          if (latest!.tie_direction !== "ascending" && latest!.tie_direction !== "descending") formInvalid(conditionRef, reasons.where_latest);
        } else if (latest!.tie_direction !== undefined) formInvalid(conditionRef, reasons.where_latest);
      }
    } else inner = parseChild(raw, conditionRef, base.compare, offered.map((condition) => conditionKey(list, condition)));
    const where = await this.conditions(conditionRef, offered, list, inner.where, depth + 1, true);
    this.suppliers.defer({ ref: conditionRef, consumer: setRef, depth: depth + 1, kind: valueKinds.identity, source: child, role: roles.child_list });
    return { ...base, child: { step: conditionRef, operation: child[KEYS.operation], records: child[KEYS.records], where, ...(inner.none ? { none: true as const } : {}), ...(count === undefined ? {} : { count }), ...(distinct === undefined ? {} : { distinct_by: distinct, distinct_compare: distinctCompare! }), ...(latest === undefined ? {} : { latest }), ...(latestTieCompare === undefined ? {} : { latest_tie_compare: latestTieCompare }), ...(child.coverage === undefined ? {} : { coverage: child.coverage }) } };
  }

  private scalarField(list: ListEntry, offered: readonly ListCondition[], path: string, conditionRef: string): ListCondition {
    const field = offered.find((entry) => conditionKey(list, entry) === path || entry[KEYS.member] === path);
    if (field === undefined || field[KEYS.child] !== undefined || isArrayMember(field[KEYS.member].slice(list[KEYS.records].length))) formInvalid(conditionRef, reasons.where_expression);
    return field!;
  }

  private async coalesced(setRef: string, offered: readonly ListCondition[], list: ListEntry, raw: JsonValue, depth: number, child: boolean, consumer?: string): Promise<SetCondition> {
    const conditionRef = ref(setRef, planningConfig.where.groups.coalesce);
    if (!isObject(raw) || Object.keys(raw).length !== planningConfig.where.groups.minimum || !Array.isArray(raw.fields) || raw.fields.length < planningConfig.where.groups.minimum || new Set(raw.fields).size !== raw.fields.length || raw.fields.some((field) => typeof field !== "string") || raw.test === undefined) formInvalid(conditionRef, reasons.where_expression);
    const fields = (raw.fields as string[]).map((field) => this.scalarField(list, offered, field, conditionRef));
    if (new Set(fields.map((field) => field[KEYS.member])).size !== fields.length) formInvalid(conditionRef, reasons.where_expression);
    const first = fields[0]!;
    const allowed = first[KEYS.compare] === compareModes.fixed_values ? canonicalJson(await this.catalog.allowedValues(first)) : undefined;
    const compatible = (await Promise.all(fields.map(async (field) => first[KEYS.compare] === field[KEYS.compare] && (first[KEYS.compare] === compareModes.value ? first[KEYS.basis] === field[KEYS.basis] : first[KEYS.compare] === compareModes.fixed_values ? canonicalJson(await this.catalog.allowedValues(field)) === allowed && canonicalJson(first[KEYS.meanings] ?? {}) === canonicalJson(field[KEYS.meanings] ?? {}) : comparisonsCompatible(first, field))))).every(Boolean);
    if (!compatible) formInvalid(conditionRef, reasons.where_expression);
    const parsed = await this.condition(setRef, conditionRef, first, raw.test as JsonValue, depth + 1, child, false, { list, offered, where: {}, ...(consumer === undefined ? {} : { consumer }) });
    if (parsed.group || resourceSteps(parsed).length > 0 || parsed.child) formInvalid(conditionRef, reasons.where_expression);
    return { ...parsed, applied: appliedModes["after-reading"], coalesce: fields.map((field) => field[KEYS.member]) };
  }
}
