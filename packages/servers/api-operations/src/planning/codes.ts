import { catalogConfig, contractsConfig, sourcesConfig, type AbsenceRule, type AppliedMode, type BranchOwnership, type ChoiceApplies, type ChoiceRule, type GroupRule, type ManyFill, type MatchAbsenceRule, type ValueKind } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import type { Answer, Binding, DefinitionCase, HandedShape, InputState, Question, ReaderKind, StepEffect, StepRole } from "./types.js";
import type { ChoiceStatus } from "./build-types.js";

type Named<T extends string> = { readonly [K in T]: K };

function named<T extends string>(words: readonly string[]): Named<T> {
  return Object.freeze(Object.fromEntries(words.map((word) => [word, word]))) as Named<T>;
}

const { answers, codes, readers, refs } = planningConfig;
const { vocabularies } = sourcesConfig.shape;

export const states = codes.states as Named<InputState>;
export const answerableStates: ReadonlySet<string> = new Set(codes.answerable_states);
export const bindings = codes.bindings as Named<Binding["kind"]>;
export const takes = codes.takes as Named<HandedShape>;
export const roles = codes.roles as Named<StepRole>;
export const choiceStatuses = codes.choices as Named<ChoiceStatus>;
export const questionKinds = codes.questions as Named<Exclude<Question["kind"], ValueKind>>;
export const wholeSet = answers.whole_set as Extract<Answer["set"], string>;
export const readerKinds = named<ReaderKind>(readers.order);
export const effects = catalogConfig.effects as Named<StepEffect>;
export const valueKinds = named<ValueKind>(vocabularies.kind);
export const absenceRules = named<AbsenceRule>(vocabularies.when_absent);
export const matchAbsenceRules = named<MatchAbsenceRule>(vocabularies.match_absent);
export const choiceRules = named<ChoiceRule>(vocabularies.choose);
export const groupRules = contractsConfig.grammar.member_group_choose as Named<GroupRule>;
export const ownerships = named<BranchOwnership>(vocabularies.ownership);
export const choiceApplies = named<ChoiceApplies>(vocabularies.applies);
export const manyFills = named<ManyFill>(vocabularies.fill);
export const definitionCases = named<DefinitionCase>(Object.keys(refs.definition_cases));
export const appliedModes = named<AppliedMode>(vocabularies.applied);
