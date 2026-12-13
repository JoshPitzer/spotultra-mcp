import { inputLabel, inputReason } from "./input-forms.js";
import { listLabel, matchNames } from "./identity-inputs.js";
import { sourceKey } from "./references.js";
import type { StepContext } from "./step-context.js";
import { KEYS, interleave, isAnyOfLookup, isObject, isSourceLookup, type IdentitySource, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { questionKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { PlanningCorpus, Question, UncheckedValue } from "./types.js";
import type { PlanAnswers } from "./build-answers.js";
import type { Known } from "./build-types.js";
import type { PlanCatalog } from "./build-catalog.js";
import { conditionKey } from "./condition-facts.js";

const { errors, texts } = planningConfig;
const reasons = errors.reasons;

export type MemberLookup = NonNullable<ValueMember["lookup"]>;
type Match = Readonly<Record<string, JsonValue>>;
type SourceNames = (source: IdentitySource) => readonly string[];

export interface Resolution {
  readonly sources?: readonly IdentitySource[];
  readonly kind?: string;
  readonly unknown?: string;
  readonly unlisted?: string;
  readonly kinds?: string;
  readonly off?: string;
  readonly none?: string;
}

interface LookupSourcesContext {
  readonly corpus: Pick<PlanningCorpus, "lookupEnabled" | "operation">;
  readonly answers: Pick<PlanAnswers, "lookupKind" | "markUsed" | "peek">;
  readonly catalog: Pick<PlanCatalog, "listOf">;
}

export function lookupSources(lookup: MemberLookup): readonly IdentitySource[] {
  if (isAnyOfLookup(lookup)) return lookup[KEYS.any_of];
  return isSourceLookup(lookup) ? [lookup[KEYS.source]] : Object.values(lookup[KEYS.sources]);
}

export function unionNames(sources: readonly IdentitySource[]): string[] {
  return [...new Set(sources.flatMap(matchNames))];
}

function whereNames(where: Match): readonly string[] {
  const { any, coalesce } = planningConfig.where.groups;
  return Object.entries(where).flatMap(([name, value]): readonly string[] => {
    if (name === any) return Array.isArray(value) ? value.flatMap((branch) => isObject(branch) ? whereNames(branch) : []) : [];
    if (name !== coalesce) return [name];
    const fields = isObject(value) ? value[planningConfig.where.coalesce_fields] : undefined;
    return Array.isArray(fields) ? fields.filter((field): field is string => typeof field === "string") : [];
  });
}

function listNames(sources: readonly IdentitySource[]): string {
  return sources.map((source) => interleave(texts.lookup_list_names, [listLabel(source), matchNames(source).join(texts.list_separator)])).join(texts.list_separator);
}

export class LookupSources {
  constructor(private readonly ports: LookupSourcesContext) {}

  async resolve(context: StepContext, member: ValueMember, lookup: MemberLookup, known: Known, at: readonly number[], match?: Match, listKey?: string): Promise<Resolution> {
    return this.resolved(context, member, lookup, known, at, match === undefined ? undefined : Object.keys(match), listKey, matchNames);
  }

  resolveSet(context: StepContext, member: ValueMember, lookup: MemberLookup, known: Known, where: Match | undefined, listKey: string): Promise<Resolution> {
    return this.resolved(context, member, lookup, known, [], where === undefined ? undefined : whereNames(where), listKey, (source) => {
      const list = this.ports.catalog.listOf(source);
      return list === undefined ? [] : list[KEYS.conditions].flatMap((condition) => [conditionKey(list, condition), condition[KEYS.member]]);
    });
  }

  private async resolved(context: StepContext, member: ValueMember, lookup: MemberLookup, known: Known, at: readonly number[], stated: readonly string[] | undefined, listKey: string | undefined, names: SourceNames): Promise<Resolution> {
    if (isAnyOfLookup(lookup)) return this.anyOf(context, member, lookup[KEYS.any_of], stated, listKey, names);
    if (isSourceLookup(lookup)) return this.enabled(context, member, [lookup[KEYS.source]]);
    const found = await this.ports.answers.lookupKind(context, lookup[KEYS.by], known, at);
    if (found === undefined) return { unknown: lookup[KEYS.by] };
    const kind = String(found);
    const source = Object.hasOwn(lookup[KEYS.sources], kind) ? lookup[KEYS.sources][kind] : undefined;
    if (source === undefined) return { unlisted: kind, kinds: Object.keys(lookup[KEYS.sources]).join(texts.list_separator) };
    return await this.ports.corpus.lookupEnabled(source[KEYS.operation]) ? { sources: [source], kind } : { off: this.lookupOff(context, member, kind) };
  }

  named(context: StepContext, key: string, found: Resolution): IdentitySource {
    const [single, ...rest] = found.sources ?? [];
    if (single !== undefined && !rest.length) return single;
    if (found.off !== undefined) return formInvalid(key, found.off);
    if (found.none !== undefined) return formInvalid(key, interleave(reasons.lookup_any_of_none, [found.none]));
    if (found.unlisted !== undefined) return formInvalid(key, interleave(reasons.lookup_no_list, [found.unlisted, found.kinds ?? ""]));
    return formInvalid(key, reasons.lookup_kind_first + inputLabel(context, found.unknown ?? ""));
  }

  unchecked(lookup: MemberLookup, found: Resolution): UncheckedValue {
    return { remedy: this.remedy(lookup, found), lists: (found.sources ?? []).map(sourceKey) };
  }

  private remedy(lookup: MemberLookup, found: Resolution): string {
    if (found.sources !== undefined) return interleave(isSourceLookup(lookup) || isAnyOfLookup(lookup) ? reasons.source_name_with_match : reasons.lookup_name_with_match, [unionNames(found.sources).join(texts.list_separator)]);
    return found.off === undefined ? "" : texts.sentence_separator + found.off;
  }

  listQuestion(context: StepContext, member: ValueMember, key: string, sources: readonly IdentitySource[]): Question {
    return {
      ref: key, kind: questionKinds.choice, ask: interleave(texts.lookup_list_ask, [inputLabel(context, member[KEYS.member])]), why: inputReason(context),
      answer_forms: { branch: sources.map((source) => ({ value: sourceKey(source), list: listLabel(source), match: matchNames(source) })) },
    };
  }

  private async anyOf(context: StepContext, member: ValueMember, sources: readonly IdentitySource[], stated: readonly string[] | undefined, listKey: string | undefined, names: SourceNames): Promise<Resolution> {
    const choice = listKey === undefined ? undefined : this.ports.answers.peek(listKey);
    const keys = sources.map(sourceKey);
    const branch = choice?.branch;
    if (choice !== undefined && listKey !== undefined) {
      this.ports.answers.markUsed(listKey);
      if (typeof branch !== "string" || !keys.includes(branch)) formInvalid(listKey, reasons.lookup_list_branch + keys.join(texts.list_separator));
    }
    const listed = choice === undefined ? sources : sources.filter((source) => sourceKey(source) === branch);
    const fitting = stated === undefined ? listed : listed.filter((source) => { const held = names(source); return stated.every((name) => held.includes(name)); });
    if (!fitting.length) return { none: listNames(listed) };
    return this.enabled(context, member, fitting);
  }

  private async enabled(context: StepContext, member: ValueMember, sources: readonly IdentitySource[]): Promise<Resolution> {
    const usable: IdentitySource[] = [];
    for (const source of sources) if (await this.ports.corpus.lookupEnabled(source[KEYS.operation])) usable.push(source);
    const [first] = sources;
    return usable.length || first === undefined ? { sources: usable } : { off: interleave(texts.source_lookup_off, [inputLabel(context, member[KEYS.member]), first[KEYS.operation]]) };
  }

  private lookupOff(context: StepContext, member: ValueMember, kind: string): string {
    const signInName = member[KEYS.sign_in_name];
    const taking = signInName?.[KEYS.for] === kind ? signInName[KEYS.operations] : [];
    const named = taking.map((id) => interleave(texts.operation_named, [id, this.ports.corpus.operation(id)?.name ?? ""])).join(texts.list_separator);
    return taking.length ? interleave(texts.gap_lookup_off_by_name, [inputLabel(context, member[KEYS.member]), kind, named]) : interleave(texts.gap_lookup_off, [inputLabel(context, member[KEYS.member]), kind]);
  }
}
