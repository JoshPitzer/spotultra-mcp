import { interleave, KEYS, pattern, rowsOf, type ItemDefinition, type JsonObject } from "@spotultra/server-core";
import { planningConfig } from "./config.js";

const { errors, formats, refs } = planningConfig;
const { definition_name: reasons } = errors.reasons;
const { definition_path: pathForm } = formats;
const names = refs.replies;
const { name: placeholderName } = refs.form_view;
const escaped = pattern(pathForm.escaped);
const literal = (text: string): string => text.replace(escaped, pathForm.escape_with);
const placeholder = pattern({ ...pathForm.placeholder, source: literal(pathForm.opened) + pathForm.placeholder.source + literal(pathForm.closed) });

type PlacedNames = readonly (readonly [string, string])[];

export function placedNames(template: string, path: string): PlacedNames | undefined {
  const literals = template.split(placeholder).map(literal);
  const found = new RegExp(pathForm.start + literals.join(pathForm.name) + pathForm.end, pathForm.flags).exec(path);
  return found === null ? undefined : (template.match(placeholder) ?? []).map((name, index) => [name, found[index + 1]!]);
}

function brokenRule(rules: JsonObject, text: string): string | undefined {
  const { [names.pattern]: form, [names.refused_extensions]: extensions } = rules;
  if (typeof form === "string" && !new RegExp(form, pathForm.flags).test(text)) return interleave(reasons.pattern, [form]);
  const refused = (Array.isArray(extensions) ? extensions : []).map(String).find((extension) => text.endsWith(extension));
  return refused === undefined ? undefined : interleave(reasons.extension, [refused]);
}

export function brokenNames(definition: ItemDefinition, path: string): string | undefined {
  const rules = new Map(rowsOf(definition.rules[names.placeholders]).map((row) => [pathForm.opened + String(row[placeholderName]) + pathForm.closed, row]));
  const placed = definition.parts.map((part) => placedNames(String(part[KEYS.path]), path)).filter((found) => found !== undefined);
  const broken = placed.map((found) => found.flatMap(([name, text]) => {
    const rule = brokenRule(rules.get(name) ?? {}, text);
    return rule === undefined ? [] : [interleave(reasons.file, [path, text, name, rule])];
  })[0]);
  return broken.every((says) => says !== undefined) ? broken[0] : undefined;
}
