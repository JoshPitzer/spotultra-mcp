import { operators } from "./comparison-primitives.js";
import { conditionToken, conditionSelection, matchesByName } from "./identity-inputs.js";
import { ref } from "./step-context.js";
import { KEYS, canonicalJson, compareModes, interleave, isArrayMember, isGapResource, isObject, shortMember, sourcesConfig, type ChildList, type IdentitySource, type JsonValue, type ListCondition, type ListEntry, type Lookup } from "@spotultra/server-core";
import { appliedModes, bindings, roles } from "./codes.js";
import { planningConfig } from "./config.js";
import { conditionInvalid, formInvalid, offeredMembers, type Invalid } from "./request.js";
import type { Binding, PlanningCorpus, SelectSpec, SetCondition } from "./types.js";
import { countRange, expressionBranches, fieldOperand, excludesValues, formsFor, fragmentOperatorsFor, parseAbsent, parseChild, parseFragment, parseTests, parseValues, takesOperators, valueOperatorsFor } from "./where.js";
import { blank, mapAllowedValue, misfitReason, sameWritten } from "./words.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanFeedback } from "./build-state.js";
import { matchOf } from "./element-answers.js";
import { conditionKey, inChildList, fragmentOperators, perRecord, arrayOf, resourceSteps, comparisonsCompatible, namesCondition, statedConditions } from "./condition-facts.js";
import type { Beside, SupplierQueue } from "./build-types.js";

const { errors, limits, refs, texts, words } = planningConfig;
const reasons = errors.reasons;
const { vocabularies } = sourcesConfig.shape;

function singleRecord(stated: JsonValue, resource: ListCondition["resource"]): boolean {
  if (matchOf(stated) !== undefined) return true;
  if (!isObject(stated) || resource === undefined || isGapResource(resource)) return false;
  return matchesByName(resource, Object.keys(stated));
}

function holdsForEach(stated: JsonValue): boolean {
  return isObject(stated) && Object.keys(stated).some((word) => excludesValues(word) || operators[word]?.primitive === "absent");
}

export class PlanConditions {
  private readonly _conditionMatches = new Map<string, SelectSpec>();

  get conditionMatches(): ReadonlyMap<string, SelectSpec> { return this._conditionMatches; }

  constructor(private readonly corpus: Pick<PlanningCorpus, "lookupEnabled">, private readonly catalog: Pick<PlanCatalog, "allowedValues" | "listOf" | "offerable">, private readonly forms: Pick<PlanForms, "conditionQuestion" | "memberLabel" | "offeredValues">, private readonly answers: Pick<PlanAnswers, "answer" | "peek">, private readonly feedback: Pick<PlanFeedback, "ask" | "block">, private readonly suppliers: SupplierQueue) {}

  async conditions(setRef: string, offered: readonly ListCondition[], list: ListEntry | undefined, stated: Readonly<Record<string, JsonValue>>, depth: number, child: boolean, consumer?: string): Promise<SetCondition[]> {
    if (depth > limits.max_depth) formInvalid(setRef, reasons.where_expression);
    const named = Object.entries(stated).map(([name, raw]) => ({ name, raw, found: statedConditions(list, offered, name) }));
    const members = named.flatMap((entry) => entry.found);
    if (new Set(members).size !== members.length) formInvalid(setRef, reasons.where_expression);
    const where: Readonly<Record<string, JsonValue>> = Object.fromEntries(named.flatMap((entry) => entry.found.map((condition) => [conditionKey(list!, condition), entry.raw] as const)));
    const available = new Map(offered.map((condition) => [conditionKey(list!, condition), condition]));
    const result: SetCondition[] = [];
    for (const { name, raw, found } of named) {
      if (name === planningConfig.where.groups.any) {
        const invalid: Invalid = conditionInvalid(setRef, name);
        if (available.has(name) && !Array.isArray(raw)) invalid(reasons.where_expression);
        if (!Array.isArray(raw) || raw.length < planningConfig.where.groups.minimum) invalid(reasons.where_group);
        const branches: SetCondition[][] = [];
        for (const [index, branch] of raw.entries()) {
          if (!isObject(branch) || Object.keys(branch).length === 0) invalid(reasons.where_group);
          branches.push(await this.conditions(ref(setRef, name + String(index)), offered, list, branch as Readonly<Record<string, JsonValue>>, depth + 1, child, consumer ?? setRef));
        }
        result.push({ member: list![KEYS.records], compare: compareModes.value, applied: appliedModes["after-reading"], ref: ref(setRef, name), branches });
        continue;
      }
      if (name === planningConfig.where.groups.coalesce) {
        result.push(await this.coalesced(setRef, offered, list!, raw, depth, child, consumer));
        continue;
      }
      if (found.length === 0) conditionInvalid(setRef, name)(reasons.where_members, offeredMembers([...available].filter(([, entry]) => this.catalog.offerable(entry)).map(([key, entry]) => this.forms.memberLabel(key, entry))));
      const stated: SetCondition[] = [];
      for (const condition of found) stated.push(await this.condition(setRef, ref(setRef, refs.where_marker + conditionKey(list!, condition)), condition, raw, depth, child, false, { list: list!, offered, where, ...(consumer === undefined ? {} : { consumer }) }));
      if (stated.length === 1 || holdsForEach(raw)) result.push(...stated);
      else result.push({ member: list![KEYS.records], compare: compareModes.value, applied: appliedModes["after-reading"], ref: ref(setRef, refs.where_marker + name), same_id: true, branches: stated.map((condition) => [condition]) });
    }
    if (expressionBranches(result) > limits.max_condition_branches) formInvalid(setRef, reasons.where_expression);
    for (const excluded of result.filter((entry) => excludesValues(entry.alternatives?.operator))) {
      const array = arrayOf(list!, excluded);
      const beside = array === undefined ? [] : result.filter((other) => other !== excluded && other.child === undefined && arrayOf(list!, other) === array);
      if (beside.length) conditionInvalid(excluded.ref, shortMember(list![KEYS.records], excluded.member))(reasons.where_array_excluded + [excluded, ...beside].map((entry) => shortMember(list![KEYS.records], entry.member)).join(texts.list_separator));
    }
    return result;
  }

  private async lookupSource(invalid: Invalid, lookup: Lookup, beside: Beside): Promise<IdentitySource> {
    const type = beside.offered.find((entry) => entry[KEYS.member] === lookup[KEYS.by]);
    const name = type === undefined ? shortMember(beside.list[KEYS.records], lookup[KEYS.by]) : conditionKey(beside.list, type);
    const kinds = Object.keys(lookup[KEYS.sources]).join(texts.list_separator);
    const stated = Object.hasOwn(beside.where, name) ? beside.where[name]! : undefined;
    const kind = type === undefined || stated === undefined || isObject(stated) || Array.isArray(stated) ? undefined : mapAllowedValue(stated, await this.catalog.allowedValues(type), type[KEYS.meanings]);
    if (kind === undefined) invalid(interleave(reasons.lookup_condition_kind, [name, kinds]));
    const source = Object.hasOwn(lookup[KEYS.sources], String(kind)) ? lookup[KEYS.sources][String(kind)] : undefined;
    if (source === undefined) invalid(interleave(reasons.lookup_no_list, [String(kind), kinds]));
    if (!await this.corpus.lookupEnabled(source[KEYS.operation])) invalid(interleave(reasons.lookup_not_enabled, [String(kind)]));
    return source;
  }

  private async condition(setRef: string, conditionRef: string, condition: ListCondition, raw: JsonValue, depth: number, child: boolean, element: boolean, beside: Beside): Promise<SetCondition> {
    const sent = { member: condition[KEYS.member], compare: condition[KEYS.compare], applied: condition[KEYS.applied], ref: conditionRef, ...(condition[KEYS.filter] === undefined ? {} : { filter: condition[KEYS.filter] }) };
    const read = { member: condition[KEYS.member], compare: condition[KEYS.compare], applied: appliedModes["after-reading"], ref: conditionRef };
    const base = { ...(element ? read : sent), ...(condition.comparison === undefined ? {} : { comparison: condition.comparison }) };
    const invalid: Invalid = conditionInvalid(conditionRef, conditionKey(beside.list, condition));
    const childList = condition[KEYS.child];
    if (childList !== undefined) return this.childCondition(beside.consumer ?? setRef, conditionRef, invalid, base, childList, raw, depth);
    const override = this.answers.answer(conditionRef);
    if (override?.token !== undefined) {
      return { ...base, ...conditionToken(conditionRef, override, condition, perRecord(condition)) };
    }
    const given = override?.match !== undefined ? { [refs.element_forms.match]: override.match } : override?.value ?? raw;
    if (depth > limits.max_depth) invalid(reasons.where_expression);
    if (isObject(given) && (Object.hasOwn(given, "all_of") || Object.hasOwn(given, "$or"))) {
      const operator = Object.hasOwn(given, "all_of") ? "all_of" : "$or";
      const branches = given[operator];
      if (operator === "all_of" && condition[KEYS.compare] !== compareModes.value || Object.keys(given).length !== 1 || !Array.isArray(branches) || branches.length < planningConfig.where.groups.minimum) invalid(reasons.where_group);
      const of: SetCondition[] = [];
      for (const [index, branch] of (branches as readonly JsonValue[]).entries()) of.push(await this.condition(setRef, ref(conditionRef, refs.element_marker + String(index)), condition, branch, depth + 1, child, false, beside));
      return { ...read, group: { operator, of } };
    }
    if (takesOperators(condition[KEYS.compare])) {
      const parsed = parseTests(given, invalid, condition[KEYS.compare]);
      const tests = parsed.tests?.map((test) => {
        const field = fieldOperand(test.operand);
        if (field === undefined) return test;
        const other = this.scalarField(beside.list, beside.offered, field, invalid);
        if (!comparisonsCompatible(condition, other)) invalid(reasons.where_expression);
        return { ...test, operand: { [planningConfig.where.syntax.field]: other[KEYS.member] } };
      });
      return { ...base, ...parsed, ...(tests === undefined ? {} : { tests }) };
    }
    const absent = parseAbsent(given, invalid, condition[KEYS.compare]);
    if (absent !== undefined) {
      if (element) invalid(reasons.where_absent);
      return { ...read, ...absent };
    }
    const several = parseValues(given, invalid, condition[KEYS.compare]);
    if (several !== undefined) {
      if (element) invalid(reasons.where_values + valueOperatorsFor(condition[KEYS.compare], !child).join(texts.list_separator));
      if (child && excludesValues(several.operator)) invalid(reasons.where_child_excluded);
      if (perRecord(condition)) invalid(reasons.where_per_record);
      const of: SetCondition[] = [];
      for (const [index, value] of several.values.entries()) of.push(await this.condition(setRef, ref(conditionRef, refs.element_marker + String(index)), condition, value, depth, child, true, beside));
      return { ...read, alternatives: { operator: several.operator, of } };
    }
    const fragment = fragmentOperators(condition).length ? parseFragment(given, invalid, condition[KEYS.compare]) : undefined;
    if (fragment !== undefined) {
      return { ...base, ...fragment };
    }
    const valueLookup = condition[KEYS.compare] === compareModes.value ? condition[KEYS.lookup] : undefined;
    if (valueLookup !== undefined && isObject(given)) return this.valueLookup(setRef, conditionRef, condition, invalid, valueLookup[KEYS.source], given, depth, beside, base);
    if (isObject(given) && fragmentOperatorsFor(condition[KEYS.compare]).length) invalid(reasons.where_whole);
    if (isObject(given) && condition[KEYS.compare] !== compareModes.identity) invalid(reasons.where_value + formsFor(condition[KEYS.compare]).join(texts.list_separator));
    if (condition[KEYS.compare] === compareModes.fixed_values) {
      const allowed = await this.catalog.allowedValues(condition);
      const shown = await this.forms.offeredValues(condition);
      const mapped = mapAllowedValue(given, allowed, condition[KEYS.meanings]);
      if (mapped === undefined) {
        const reason = misfitReason([given], allowed, condition[KEYS.meanings]);
        this.feedback.ask(this.forms.conditionQuestion(conditionRef, condition, given, allowed, reason, shown));
        return base;
      }
      return { ...base, value: mapped, ...(sameWritten(mapped, given) ? {} : { mapped_from: given }) };
    }
    if (condition[KEYS.compare] === compareModes.value) {
      if (blank(given)) invalid(reasons.where_blank);
      return { ...base, value: given };
    }
    const listed = condition[KEYS.resource];
    const identity = typeof given === "number" && Number.isSafeInteger(given) ? String(given) : given;
    const lookup = listed !== undefined && isGapResource(listed) ? listed[KEYS.lookup] : undefined;
    const resource = lookup !== undefined && isObject(given) ? await this.lookupSource(invalid, lookup, beside) : listed;
    if (resource === undefined || isGapResource(resource)) {
      const gap = resource?.[KEYS.gap] ?? "";
      if (!gap.startsWith(words.external_gap_prefix) || typeof identity !== "string") {
        this.feedback.block(conditionRef, interleave(texts.blocked_resource_gap, [gap]));
        return base;
      }
      if (blank(identity)) invalid(reasons.where_blank);
      return { ...base, value: identity };
    }
    if (typeof identity === "string") {
      if (blank(identity)) invalid(reasons.where_blank);
      return { ...base, value: identity };
    }
    return this.selected(setRef, conditionRef, condition, resource, given, depth, beside, base);
  }

  private selected(setRef: string, conditionRef: string, condition: ListCondition, source: IdentitySource, given: JsonValue, depth: number, beside: Beside, base: SetCondition, conditions?: Readonly<Record<string, Binding>>): SetCondition {
    const spec = conditionSelection(conditionRef, given, source, condition, (entry) => this.catalog.listOf(entry));
    this._conditionMatches.set(conditionRef, spec);
    this.suppliers.defer({ ref: conditionRef, consumer: beside.consumer ?? setRef, depth: depth + 1, source, role: roles.condition, ...(conditions === undefined ? {} : { conditions }) });
    return { ...base, resource_step: spec.step, match: Object.fromEntries(Object.entries(spec.match ?? {}).map(([member, value]) => [shortMember(source[KEYS.records], member), value])) };
  }

  private valueLookup(setRef: string, conditionRef: string, condition: ListCondition, invalid: Invalid, source: IdentitySource, given: JsonValue, depth: number, beside: Beside, base: SetCondition): SetCondition {
    const records = beside.list[KEYS.records];
    const needed = (source[KEYS.context] ?? []).map((binding) => binding[KEYS.from_condition]).filter((member): member is string => member !== undefined);
    const unavailable = (): never => invalid(interleave(reasons.condition_lookup_unavailable, [needed.map((entry) => shortMember(records, entry)).join(texts.list_separator)]));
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

  private async childCondition(setRef: string, conditionRef: string, invalid: Invalid, base: SetCondition, child: ChildList, raw: JsonValue, depth: number): Promise<SetCondition> {
    const list = this.catalog.listOf(child);
    if (list === undefined) {
      this.feedback.block(conditionRef, interleave(texts.blocked_child_list, [child[KEYS.operation]]));
      return base;
    }
    if (!child[KEYS.context].some((binding) => binding[KEYS.from_member] !== undefined)) {
      this.feedback.block(conditionRef, interleave(texts.blocked_child_unbound, [child[KEYS.operation]]));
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
      if (Object.keys(raw).length !== 1) invalid(reasons.where_count);
      const spec = raw[planningConfig.where.syntax.count] ?? raw[planningConfig.where.syntax.latest];
      if (!isObject(spec) || !isObject(spec[planningConfig.where.syntax.where])) invalid(reasons.where_count);
      inner = { none: false, where: spec[planningConfig.where.syntax.where] as Readonly<Record<string, JsonValue>> };
      if (Object.hasOwn(raw, planningConfig.where.syntax.count)) {
        if (Object.keys(spec).some((key) => ![planningConfig.where.syntax.where, planningConfig.where.syntax.threshold, planningConfig.where.syntax.distinct].includes(key)) || !isObject(spec[planningConfig.where.syntax.threshold])) invalid(reasons.where_count);
        const parsed = parseTests(spec[planningConfig.where.syntax.threshold] as JsonValue, invalid, compareModes.number);
        if (parsed.or_absent || parsed.tests?.some((test) => typeof test.operand !== "number" || !Number.isInteger(test.operand) || test.operand < 0)) invalid(reasons.where_count);
        count = { ...base, compare: compareModes.number, ...parsed };
        if (countRange(count, 0, Number.POSITIVE_INFINITY) === false) invalid(reasons.where_interval);
        const distinctBy = spec[planningConfig.where.syntax.distinct];
        if (distinctBy !== undefined) {
          if (typeof distinctBy !== "string") invalid(reasons.where_count);
          const field = this.scalarField(list, list[KEYS.conditions], distinctBy as string, invalid);
          distinct = field[KEYS.member];
          distinctCompare = field[KEYS.compare];
        }
      } else {
        latest = child.ordering;
        if (Object.keys(spec).length !== 1 || Object.keys(inner.where).length === 0 || latest === undefined || !latest.basis) invalid(reasons.where_latest);
        const order = this.scalarField(list, offered, latest!.member, invalid);
        if (order[KEYS.compare] !== compareModes.date) invalid(reasons.where_latest);
        if (latest!.tie_breaker !== undefined) {
          const tie = this.scalarField(list, list[KEYS.conditions], latest!.tie_breaker!, invalid);
          latestTieCompare = tie[KEYS.compare];
          if (!vocabularies.tie_direction.some((direction) => direction === latest!.tie_direction)) invalid(reasons.where_latest);
        } else if (latest!.tie_direction !== undefined) invalid(reasons.where_latest);
      }
    } else inner = parseChild(raw, invalid, base.compare, offered.map((condition) => conditionKey(list, condition)));
    const where = await this.conditions(conditionRef, offered, list, inner.where, depth + 1, true);
    this.suppliers.defer({ ref: conditionRef, consumer: setRef, depth: depth + 1, source: child, role: roles.child_list });
    return { ...base, child: { step: conditionRef, operation: child[KEYS.operation], records: child[KEYS.records], where, ...(inner.none ? { none: true as const } : {}), ...(count === undefined ? {} : { count }), ...(distinct === undefined ? {} : { distinct_by: distinct, distinct_compare: distinctCompare! }), ...(latest === undefined ? {} : { latest }), ...(latestTieCompare === undefined ? {} : { latest_tie_compare: latestTieCompare }), ...(child.coverage === undefined ? {} : { coverage: child.coverage }) } };
  }

  private scalarField(list: ListEntry, offered: readonly ListCondition[], path: string, invalid: Invalid): ListCondition {
    const field = offered.find((entry) => namesCondition(list, entry, path));
    if (field === undefined || field[KEYS.child] !== undefined || isArrayMember(field[KEYS.member].slice(list[KEYS.records].length))) invalid(reasons.where_expression);
    return field!;
  }

  private async coalesced(setRef: string, offered: readonly ListCondition[], list: ListEntry, raw: JsonValue, depth: number, child: boolean, consumer?: string): Promise<SetCondition> {
    const conditionRef = ref(setRef, planningConfig.where.groups.coalesce);
    const invalid: Invalid = conditionInvalid(conditionRef, planningConfig.where.groups.coalesce);
    const named = isObject(raw) ? raw[planningConfig.where.coalesce_fields] : undefined;
    const test = isObject(raw) ? raw[planningConfig.where.coalesce_test] : undefined;
    if (!isObject(raw) || Object.keys(raw).length !== planningConfig.where.groups.minimum || !Array.isArray(named) || named.length < planningConfig.where.groups.minimum || new Set(named).size !== named.length || named.some((field) => typeof field !== "string") || test === undefined) invalid(reasons.where_expression);
    const fields = (named as string[]).map((field) => this.scalarField(list, offered, field, invalid));
    if (new Set(fields.map((field) => field[KEYS.member])).size !== fields.length) invalid(reasons.where_expression);
    const first = fields[0]!;
    const allowed = first[KEYS.compare] === compareModes.fixed_values ? canonicalJson(await this.catalog.allowedValues(first)) : undefined;
    const compatible = (await Promise.all(fields.map(async (field) => first[KEYS.compare] === field[KEYS.compare] && (first[KEYS.compare] === compareModes.value ? first[KEYS.basis] === field[KEYS.basis] : first[KEYS.compare] === compareModes.fixed_values ? canonicalJson(await this.catalog.allowedValues(field)) === allowed && canonicalJson(first[KEYS.meanings] ?? {}) === canonicalJson(field[KEYS.meanings] ?? {}) : comparisonsCompatible(first, field))))).every(Boolean);
    if (!compatible) invalid(reasons.where_expression);
    const parsed = await this.condition(setRef, conditionRef, first, test as JsonValue, depth + 1, child, false, { list, offered, where: {}, ...(consumer === undefined ? {} : { consumer }) });
    if (parsed.group || resourceSteps(parsed).length > 0 || parsed.child) invalid(reasons.where_expression);
    return { ...parsed, applied: appliedModes["after-reading"], coalesce: fields.map((field) => field[KEYS.member]) };
  }
}
