import { isLoaded, isOmittedEffect, isOmittedFrom, isOmittedValue, KEYS, memberRefusals, type JsonObject, type Omission, type ValueSourceDocument } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { ref } from "./references.js";
import type { PlanningCorpus } from "./types.js";

const names = planningConfig.refs.replies;

interface UnansweredInput {
  readonly step: string;
  readonly member: string;
}

function statementView(step: string, statement: Omission): JsonObject | undefined {
  if (isOmittedValue(statement)) return { [names.value]: statement.value };
  if (isOmittedFrom(statement)) return { [names.from]: ref(step, statement.from) };
  return isOmittedEffect(statement) ? { [names.effect]: statement.effect } : undefined;
}

type OperationOf = (step: string) => string | undefined;

function documentOf(corpus: Pick<PlanningCorpus, "valueSource">, operationOf: OperationOf, step: string): ValueSourceDocument | undefined {
  const operation = operationOf(step);
  const loaded = operation === undefined ? undefined : corpus.valueSource(operation);
  return isLoaded(loaded) ? loaded.document : undefined;
}

export function namedForm(corpus: Pick<PlanningCorpus, "valueSource">, operationOf: OperationOf, { step, member }: UnansweredInput): JsonObject {
  const form = documentOf(corpus, operationOf, step)?.[KEYS.members].find((entry) => entry[KEYS.member] === member)?.[KEYS.form];
  return form?.named === undefined ? {} : { [KEYS.form]: { ...form } };
}

export function refusedInputs(corpus: Pick<PlanningCorpus, "valueSource">, operationOf: OperationOf, inputs: readonly UnansweredInput[]): Readonly<Record<string, JsonObject>> {
  const entries = inputs.flatMap(({ step, member }) => {
    const document = documentOf(corpus, operationOf, step);
    const refusals = document === undefined ? [] : memberRefusals(document, member);
    return refusals.length ? [[ref(step, member), Object.fromEntries(refusals.map(({ value, correction }) => [String(value), correction]))] as const] : [];
  });
  return Object.freeze(Object.fromEntries(entries));
}

export function omittedInputs(corpus: Pick<PlanningCorpus, "valueSource">, operationOf: OperationOf, inputs: readonly UnansweredInput[]): Readonly<Record<string, JsonObject>> {
  const entries = inputs.flatMap(({ step, member }) => {
    const statement = documentOf(corpus, operationOf, step)?.[KEYS.members].find((entry) => entry[KEYS.member] === member)?.[KEYS.if_omitted];
    const shown = statement === undefined ? undefined : statementView(step, statement);
    return shown === undefined ? [] : [[ref(step, member), shown] as const];
  });
  return Object.freeze(Object.fromEntries(entries));
}
