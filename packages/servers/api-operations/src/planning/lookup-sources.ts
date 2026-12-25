import { inputLabel, inputReason } from "./input-forms.js";
import { listLabel, matchNames, noListFits } from "./identity-inputs.js";
import { lookupListRef, pooledRef, ref, sourceKey } from "./references.js";
import type { StepContext } from "./step-context.js";
import { KEYS, interleave, isAnyOfLookup, isLoaded, isObject, isSourceLookup, sameNameKey, type IdentitySource, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { questionKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { LookupAdvice, PlanningCorpus, Question, Remedy } from "./types.js";
import type { PlanAnswers } from "./build-answers.js";
import type { Known } from "./build-types.js";
import type { PlanCatalog } from "./build-catalog.js";
import { conditionNames } from "./condition-facts.js";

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
  readonly none?: readonly IdentitySource[];
}

interface LookupSourcesContext {
  readonly corpus: Pick<PlanningCorpus, "lookupEnabled" | "operation" | "valueSource">;
  readonly answers: Pick<PlanAnswers, "lookupKind" | "markUsed" | "peek" | "setAside">;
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

export class LookupSources {
  constructor(private readonly ports: LookupSourcesContext) {}

  async resolve(context: StepContext, member: ValueMember, lookup: MemberLookup, known: Known, at: readonly number[], match?: Match, key?: string): Promise<Resolution> {
    return this.resolved(context, member, lookup, known, at, match === undefined ? undefined : Object.keys(match), key, matchNames);
  }

  resolveSet(context: StepContext, member: ValueMember, lookup: MemberLookup, known: Known, where: Match | undefined, key: string): Promise<Resolution> {
    return this.resolved(context, member, lookup, known, [], where === undefined ? undefined : whereNames(where), key, (source) => {
      const list = this.ports.catalog.listOf(source);
      return list === undefined ? [] : conditionNames(list);
    });
  }

  private async resolved(context: StepContext, member: ValueMember, lookup: MemberLookup, known: Known, at: readonly number[], stated: readonly string[] | undefined, key: string | undefined, names: SourceNames): Promise<Resolution> {
    if (isAnyOfLookup(lookup)) return this.anyOf(context, member, lookup[KEYS.any_of], stated, key, names);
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
    return this.refused(context, key, found);
  }

  fits(context: StepContext, key: string, found: Resolution): readonly IdentitySource[] {
    return found.sources?.length ? found.sources : [this.refused(context, key, found)];
  }

  private refused(context: StepContext, key: string, found: Resolution): never {
    if (found.off !== undefined) return formInvalid(key, found.off);
    if (found.none !== undefined) return noListFits(key, found.none);
    if (found.unlisted !== undefined) return formInvalid(key, interleave(reasons.lookup_no_list, [found.unlisted, found.kinds ?? ""]));
    return formInvalid(key, reasons.lookup_kind_first + inputLabel(context, found.unknown ?? ""), {}, ref(context.key, found.unknown ?? ""));
  }

  unchecked(lookup: MemberLookup, found: Resolution): LookupAdvice {
    return { remedy: this.remedy(lookup, found), lists: (found.sources ?? []).map(sourceKey) };
  }

  private remedy(lookup: MemberLookup, found: Resolution): Remedy {
    if (found.sources !== undefined) return { says: isSourceLookup(lookup) || isAnyOfLookup(lookup) ? reasons.source_name_with_match : reasons.lookup_name_with_match, members: unionNames(found.sources) };
    return { says: found.off === undefined ? "" : texts.sentence_separator + found.off, members: [] };
  }

  listQuestion(context: StepContext, member: ValueMember, key: string, sources: readonly IdentitySource[]): Question {
    return {
      ref: key, kind: questionKinds.choice, ask: interleave(texts.lookup_list_ask, [inputLabel(context, member[KEYS.member])]), why: inputReason(context),
      answer_forms: { branch: sources.map((source) => ({ value: sourceKey(source), list: listLabel(source), match: matchNames(source) })) },
    };
  }

  private async anyOf(context: StepContext, member: ValueMember, sources: readonly IdentitySource[], stated: readonly string[] | undefined, key: string | undefined, names: SourceNames): Promise<Resolution> {
    const listKey = key === undefined ? undefined : lookupListRef(key);
    const choice = listKey === undefined ? undefined : this.ports.answers.peek(listKey);
    const keys = sources.map(sourceKey);
    const branch = choice?.branch;
    if (choice !== undefined && listKey !== undefined) {
      this.ports.answers.markUsed(listKey);
      if (typeof branch !== "string" || !keys.includes(branch)) formInvalid(listKey, reasons.lookup_list_branch + keys.join(texts.list_separator));
    }
    const listed = choice === undefined ? sources : sources.filter((source) => sourceKey(source) === branch);
    if (key !== undefined) this.setAside(key, listed, sources);
    const fitting = stated === undefined ? listed : listed.filter((source) => { const held = new Set(names(source).map(sameNameKey)); return stated.every((name) => held.has(sameNameKey(name))); });
    if (!fitting.length) return { none: listed };
    return this.enabled(context, member, fitting);
  }

  private setAside(key: string, listed: readonly IdentitySource[], sources: readonly IdentitySource[]): void {
    const kept = new Set(listed.flatMap((source) => this.members(source)));
    const left = sources.filter((source) => !listed.includes(source));
    this.ports.answers.setAside(key, new Set(left.flatMap((source) => this.members(source)).filter((name) => !kept.has(name))));
    for (const source of left) this.ports.answers.setAside(pooledRef(key, source), new Set(this.members(source)));
  }

  private members(source: IdentitySource): readonly string[] {
    const loaded = this.ports.corpus.valueSource(source[KEYS.operation]);
    return isLoaded(loaded) ? loaded.document[KEYS.members].map((entry) => entry[KEYS.member]) : [];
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
