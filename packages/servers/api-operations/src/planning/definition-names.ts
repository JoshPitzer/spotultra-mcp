import { interleave, KEYS, rowsOf, type ItemDefinition, type JsonObject } from "@spotultra/server-core";
import type { PlanInputRegistry } from "./build-state.js";
import { planningConfig } from "./config.js";
import { statedFiles } from "./definition-files.js";
import { placedNames } from "./definition-paths.js";
import { formInvalid } from "./request.js";
import type { StepContext } from "./step-context.js";
import type { PlanningCorpus } from "./types.js";

const { errors, formats } = planningConfig;
const { definition_name: reasons } = errors.reasons;
const { definition_path: pathForm } = formats;

function brokenRule(rules: JsonObject, text: string): string | undefined {
  const { [KEYS.pattern]: form, [KEYS.refused_extensions]: extensions } = rules;
  if (typeof form === "string" && !new RegExp(form, pathForm.flags).test(text)) return interleave(reasons.pattern, [form]);
  const refused = (Array.isArray(extensions) ? extensions : []).map(String).find((extension) => text.endsWith(extension));
  return refused === undefined ? undefined : interleave(reasons.extension, [refused]);
}

function brokenNames(definition: ItemDefinition, path: string): string | undefined {
  const rules = new Map(rowsOf(definition.rules[KEYS.placeholders]).map((row) => [pathForm.opened + String(row[KEYS.name]) + pathForm.closed, row]));
  const placed = definition.parts.map((part) => placedNames(String(part[KEYS.path]), path)).filter((found) => found !== undefined);
  const broken = placed.map((found) => found.flatMap(([name, text]) => {
    const rule = brokenRule(rules.get(name) ?? {}, text);
    return rule === undefined ? [] : [interleave(reasons.file, [path, text, name, rule])];
  })[0]);
  return broken.every((says) => says !== undefined) ? broken[0] : undefined;
}

export async function checkDefinitionNames(corpus: Pick<PlanningCorpus, "itemDefinition">, registry: Pick<PlanInputRegistry, "byRef">, context: StepContext): Promise<void> {
  const stated = await statedFiles(corpus, registry, context);
  if (stated === undefined) return;
  const misnamed = stated.paths.map((path) => brokenNames(stated.definition, path)).filter((says) => says !== undefined);
  if (misnamed.length) formInvalid(stated.ref, misnamed.join(reasons.between));
}
