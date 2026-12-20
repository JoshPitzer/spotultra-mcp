import { isLoaded, isOmittedEffect, isOmittedFrom, isOmittedValue, KEYS, type JsonObject, type Omission } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { ref } from "./references.js";
import type { PlanningCorpus } from "./types.js";

const names = planningConfig.refs.replies;

export interface OmittedInput {
  readonly step: string;
  readonly member: string;
}

function statementView(step: string, statement: Omission): JsonObject | undefined {
  if (isOmittedValue(statement)) return { [names.value]: statement.value };
  if (isOmittedFrom(statement)) return { [names.from]: ref(step, statement.from) };
  return isOmittedEffect(statement) ? { [names.effect]: statement.effect } : undefined;
}

export function omittedInputs(corpus: Pick<PlanningCorpus, "valueSource">, operationOf: (step: string) => string | undefined, inputs: readonly OmittedInput[]): Readonly<Record<string, JsonObject>> {
  const entries = inputs.flatMap(({ step, member }) => {
    const operation = operationOf(step);
    const loaded = operation === undefined ? undefined : corpus.valueSource(operation);
    const statement = isLoaded(loaded) ? loaded.document[KEYS.members].find((entry) => entry[KEYS.member] === member)?.[KEYS.if_omitted] : undefined;
    const shown = statement === undefined ? undefined : statementView(step, statement);
    return shown === undefined ? [] : [[ref(step, member), shown] as const];
  });
  return Object.freeze(Object.fromEntries(entries));
}
