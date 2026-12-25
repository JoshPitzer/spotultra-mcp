import { requestAddress, rowsOf, sourcesConfig, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { definitionMembers } from "./input-facts.js";
import { table, tableOf } from "./reply-tables.js";
import type { DefinitionCase, PlannedDefinition } from "./types.js";

const { refs } = planningConfig;
const names = refs.replies;
const columns = refs.tables;
const { name } = refs.form_view;

function heldFor(stated: JsonObject, cases: readonly DefinitionCase[]): JsonObject {
  const { [names.required_on]: requiring, ...rest } = stated;
  const others = Object.entries(refs.definition_cases).filter(([name]) => !cases.includes(name as DefinitionCase)).map(([, text]) => text);
  const held = Object.fromEntries(Object.entries(rest).filter(([key]) => !others.includes(key)));
  if (requiring === undefined) return held;
  if (cases.length > 1) return { ...held, [names.required_on]: requiring };
  return cases.includes(requiring as DefinitionCase) ? { ...held, [names.required]: true } : held;
}

function contentView(content: JsonObject, cases: readonly DefinitionCase[]): JsonObject {
  const { [names.members]: members, ...rest } = content;
  const shown = rowsOf(members).map((member) => contentView(member, cases));
  return { ...heldFor(rest, cases), ...(members === undefined ? {} : { [names.members]: table(shown, columns.definition_members, name) ?? [] }) };
}

function partView(part: JsonObject, format: string): JsonObject {
  const { [names.formats]: formats, ...rest } = part;
  return { ...rest, ...(formats === undefined ? {} : { [format]: formats }) };
}

function definitionView({ input, definition, cases }: PlannedDefinition): JsonObject {
  if ("problem" in definition) return { status: sourcesConfig.statuses.unavailable, code: sourcesConfig.errors.definition.code, reason: definition.problem };
  const { [names.placeholders]: placeholders, ...rules } = definition.rules;
  const member = definitionMembers(input).format;
  const format = requestAddress(member)?.path ?? member;
  const contents = Object.entries(definition.contents).map(([path, content]): [string, JsonValue] => [path, contentView(content, cases)]);
  return {
    ...heldFor(rules, cases),
    [names.parts]: table(definition.parts.map((part) => heldFor(partView(part, format), cases)), columns.definition_parts.map((column) => column === names.formats ? format : column), names.path) ?? [],
    ...tableOf(names.placeholders, rowsOf(placeholders), columns.definition_placeholders, name),
    ...(contents.length ? { [names.contents]: Object.fromEntries(contents) } : {}),
  };
}

export function definitionsView(definitions: readonly PlannedDefinition[]): JsonObject {
  return definitions.length ? { [names.definitions]: Object.fromEntries(definitions.map((planned) => [String(planned.id), definitionView(planned)])) } : {};
}
