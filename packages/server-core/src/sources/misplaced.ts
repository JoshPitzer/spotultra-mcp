import type { RunParameters } from "../contracts/index.js";
import type { JsonObject } from "../shared/json.js";
import { interleave } from "../shared/interleave.js";
import { ARRAY_SUFFIX, LOCATION_SEPARATOR, MEMBER_SEPARATOR, isUnder } from "../shared/addresses.js";
import { requestMember } from "./addresses.js";
import { sourcesConfig } from "./config.js";
import { givenValues, type GivenValues } from "./given-values.js";
import { KEYS } from "./shape.js";
import type { ValueMember } from "./types.js";

const { errors: { misplaced: text } } = sourcesConfig;

interface MisplacedInput {
  readonly member: string;
  readonly correction: string;
}

function container(member: string): string {
  const cut = Math.max(member.lastIndexOf(MEMBER_SEPARATOR), member.indexOf(LOCATION_SEPARATOR));
  return member.slice(0, cut + 1);
}

function besideAlone(given: GivenValues, member: ValueMember): readonly MisplacedInput[] {
  const own = member[KEYS.member];
  const value = member[KEYS.alone]?.find((entry) => given.get(own)?.includes(entry));
  if (value === undefined) return [];
  const correction = interleave(text.alone, [own, JSON.stringify(value)]);
  const beside = [...given.keys()].filter((other) => other.startsWith(container(own)) && !isUnder(other, own)).map((other) => other.split(ARRAY_SUFFIX)[0]!);
  return [...new Set(beside)].map((other) => ({ member: other, correction }));
}

function besideRun(given: GivenValues, { inputs, forms }: RunParameters): readonly MisplacedInput[] {
  if (inputs.parameters === undefined) return [];
  const list = requestMember(inputs.parameters);
  const jobType = given.get(requestMember(inputs.job_type))?.find((value): value is string => typeof value === "string" && Object.hasOwn(forms, value));
  if (jobType === undefined || ![...given.keys()].some((member) => isUnder(member, list))) return [];
  return [{ member: list, correction: interleave(text.run, [jobType, requestMember(inputs.execution), JSON.stringify(forms[jobType])]) }];
}

export function misplacedRefusal(values: unknown, members: readonly ValueMember[], run?: RunParameters): JsonObject | undefined {
  const found = misplacedInputs(givenValues(values), members, run);
  return found.length ? { message: text.message, refusals: found.map((entry) => ({ ...entry })) } : undefined;
}

export function misplacedInputs(given: GivenValues, members: readonly ValueMember[], run?: RunParameters): readonly MisplacedInput[] {
  return [...members.flatMap((member) => besideAlone(given, member)), ...run === undefined ? [] : besideRun(given, run)];
}
