import { type JsonObject, type JsonValue } from "../shared/json.js";
import { sourcesConfig } from "./config.js";
import { givenValues } from "./given-values.js";
import { KEYS } from "./shape.js";
import { isAnsweredRefusal, isLoaded, type ValueSourceDocument, type ValueSourceLayer } from "./types.js";

const text = sourcesConfig.errors.service_refusal;

export function serviceRefusalValues(layer: ValueSourceLayer, id: string): readonly unknown[] {
  const loaded = layer.operation(id);
  return isLoaded(loaded) ? (loaded.document[KEYS.service_refusals] ?? []).flatMap((rule) => rule[KEYS.values]) : [];
}

interface MemberRefusal {
  readonly value: JsonValue;
  readonly correction: string;
}

export function memberRefusals(document: ValueSourceDocument, member: string): readonly MemberRefusal[] {
  return (document[KEYS.service_refusals] ?? []).filter((rule) => rule[KEYS.member] === member).flatMap((rule) => rule[KEYS.values].map((value) => ({ value, correction: rule[KEYS.correction] })));
}

export function refusedValues(document: ValueSourceDocument, values: unknown): JsonObject | undefined {
  const refusals = document[KEYS.service_refusals] ?? [];
  if (!refusals.length) return undefined;
  const given = givenValues(values);
  const matched = refusals.flatMap((refusal) => {
    const at = given.get(refusal[KEYS.member]) ?? [];
    return refusal[KEYS.values].filter((value) => at.includes(value)).map((value) => ({ refusal, value }));
  });
  if (!matched.length) return undefined;
  const { message } = matched.every(({ refusal }) => isAnsweredRefusal(refusal)) ? text : text.accepted;
  return {
    message,
    refusals: matched.map(({ refusal, value }): JsonObject => ({
      member: refusal[KEYS.member],
      value,
      ...(isAnsweredRefusal(refusal) ? { basis: text.basis, http_status: refusal[KEYS.http_status] } : { basis: text.accepted.basis }),
      error_code: refusal[KEYS.error_code],
      correction: refusal[KEYS.correction],
      ...(refusal[KEYS.evidence] === undefined ? {} : { evidence: refusal[KEYS.evidence] }),
    })),
  };
}
