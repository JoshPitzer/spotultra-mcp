import { KEYS, isFieldPart, shortMember, type DefaultPart, type IdentitySource, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { listLabel } from "./identity-inputs.js";
import { planningConfig } from "./config.js";

export function defaultFacts(source: IdentitySource, identityFrom: string, parts: readonly DefaultPart[], separator: string): JsonObject {
  const names = planningConfig.refs.replies;
  const shown = parts.map((part) => isFieldPart(part) ? { ...part, [KEYS.field]: shortMember(source[KEYS.records], part[KEYS.field]) } : part);
  return { [names.list]: listLabel(source), [names.identity_from]: identityFrom, [names.parts]: shown as JsonValue, [names.separator]: separator };
}
