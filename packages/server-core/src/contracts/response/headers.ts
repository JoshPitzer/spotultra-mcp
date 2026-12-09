import type { ContractValidationContext } from "../validation/options.js";
import { declaresDeprecation } from "../descriptors/deprecation.js";
import { loadMemberArray } from "../descriptors/response.js";
import type { ResponseMember } from "../model/types.js";
import { shared } from "../../shared/config.js";
import { responseConfig } from "./config.js";
import { CLOSED_KEYS, KEYS, PATTERNS, TYPES } from "../schema/vocabulary.js";
import type { NodeBudget } from "../validation/budget.js";
import { fail } from "../validation/errors.js";
import { isPlainJsonArray, isPlainJsonObject, ownKeys, readOwnDataValue, requireClosedKeys, requireString, utf8Bytes } from "../validation/json.js";

const HEADER_SYNTAX = responseConfig.syntax.response_header;

export function loadResponseHeaders(context: ContractValidationContext, raw: { readonly present: boolean; readonly value: unknown }, budget: NodeBudget): readonly ResponseMember[] | undefined {
  if (!raw.present) return undefined;
  if (!isPlainJsonObject(raw.value)) fail();
  requireClosedKeys(raw.value, CLOSED_KEYS.members_section);
  const members = readOwnDataValue(raw.value, KEYS.members);
  if (!members.present || !isPlainJsonArray(members.value, context.limits.maxArrayLength)) fail();
  const result: ResponseMember[] = [];
  const seen = new Set<string>();
  for (const value of members.value) {
    if (!isPlainJsonObject(value)) fail();
    const name = requireString(value, KEYS.name);
    if (!PATTERNS.response_header_name.test(name) || utf8Bytes(name) > context.limits.maxHeaderNameBytes || seen.has(name.toLowerCase()) || declaresDeprecation(context, value)) fail();
    seen.add(name.toLowerCase());
    const normalized: Record<string, unknown> = {};
    for (const key of ownKeys(value)) normalized[key] = readOwnDataValue(value, key).value;
    normalized[KEYS.name] = HEADER_SYNTAX.member_placeholder;
    const member = loadMemberArray(context, [normalized], 1, budget)[0];
    if (member === undefined) fail();
    if (name.endsWith(shared.http.response_header_wildcard_suffix) && (member.type !== TYPES.object || member.additionalPropertiesType === undefined)) fail();
    result.push(Object.freeze({ ...member, name }));
  }
  return Object.freeze(result);
}
