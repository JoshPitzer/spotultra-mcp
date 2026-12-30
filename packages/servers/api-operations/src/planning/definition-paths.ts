import { pattern } from "@spotultra/server-core";
import { planningConfig } from "./config.js";

const { definition_path: pathForm } = planningConfig.formats;
const escaped = pattern(pathForm.escaped);
const literal = (text: string): string => text.replace(escaped, pathForm.escape_with);
const placeholder = pattern({ ...pathForm.placeholder, source: literal(pathForm.opened) + pathForm.placeholder.source + literal(pathForm.closed) });

type PlacedNames = readonly (readonly [string, string])[];

export function placedNames(template: string, path: string): PlacedNames | undefined {
  const literals = template.split(placeholder).map(literal);
  const found = new RegExp(pathForm.start + literals.join(pathForm.name) + pathForm.end, pathForm.flags).exec(path);
  return found === null ? undefined : (template.match(placeholder) ?? []).map((name, index) => [name, found[index + 1]!]);
}
