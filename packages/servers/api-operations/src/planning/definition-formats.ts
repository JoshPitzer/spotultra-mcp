import { interleave, isOmittedValue, KEYS, pattern, type ItemDefinition, type JsonValue, type ValueSourceDocument } from "@spotultra/server-core";
import type { PlanInputRegistry } from "./build-state.js";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { definitionMembers, leaves } from "./input-facts.js";
import { formInvalid } from "./request.js";
import { ref, type StepContext } from "./step-context.js";
import type { PlanningCorpus } from "./types.js";
import { sameName } from "./words.js";

const { errors, formats, refs, texts } = planningConfig;
const { definition_format: reasons } = errors.reasons;
const { definition_path: pathForm } = formats;
const placeholder = pattern(pathForm.placeholder);
const escaped = pattern(pathForm.escaped);

function fits(template: string, path: string): boolean {
  const literals = template.split(placeholder).map((literal) => literal.replace(escaped, pathForm.escape_with));
  return new RegExp(pathForm.start + literals.join(pathForm.name) + pathForm.end, pathForm.flags).test(path);
}

function formatsOf(definition: ItemDefinition, path: string): readonly string[] {
  const stated = definition.parts.filter((part) => fits(String(part[KEYS.path]), path)).map((part) => part[refs.replies.formats]);
  return stated.every(Array.isArray) ? [...new Set(stated.flat().map(String))] : [];
}

function appliedFormat(document: ValueSourceDocument, formatMember: string): JsonValue | undefined {
  const statement = document[KEYS.members].find((member) => member[KEYS.member] === formatMember)?.[KEYS.if_omitted];
  return statement !== undefined && isOmittedValue(statement) ? statement.value : undefined;
}

interface BoundFile {
  readonly path: string;
  readonly accepted: readonly string[];
}

function shares(accepted: readonly string[], others: readonly string[]): boolean {
  return accepted.some((name) => others.includes(name));
}

function common(files: readonly BoundFile[]): readonly string[] {
  return files.reduce<readonly string[]>((left, file) => left.filter((name) => file.accepted.includes(name)), files[0]?.accepted ?? []);
}

function apart(files: readonly BoundFile[]): readonly BoundFile[] {
  const at = files.findIndex((_, index) => !common(files.slice(0, index + 1)).length);
  if (at < 0) return [];
  const last = files[at]!;
  const earlier = files.slice(0, at);
  const single = earlier.find((file) => !shares(file.accepted, last.accepted));
  return [...single === undefined ? earlier : [single], last];
}

function fileText({ path, accepted }: BoundFile): string {
  return interleave(reasons.file, [path, accepted.join(texts.list_separator)]);
}

export async function checkDefinitionFormats(corpus: Pick<PlanningCorpus, "itemDefinition">, registry: Pick<PlanInputRegistry, "byRef" | "replace">, { key, loaded: { document } }: StepContext): Promise<void> {
  const content = document[KEYS.content]?.find((entry) => entry[KEYS.definition_ref] !== undefined);
  const id = content?.[KEYS.definition_ref];
  if (content === undefined || id === undefined) return;
  const members = definitionMembers(content[KEYS.input]);
  const paths = registry.byRef.get(ref(key, members.path));
  if (paths?.binding?.kind !== bindings.value) return;
  const definition = await corpus.itemDefinition(id);
  if ("problem" in definition) return;
  const files = leaves(paths.binding.value).map(String).map((path) => ({ path, accepted: formatsOf(definition, path) })).filter(({ accepted }) => accepted.length > 0);
  const clashing = apart(files);
  if (clashing.length) formInvalid(paths.ref, interleave(reasons.apart, [clashing.map(fileText).join(texts.list_separator)]));
  const format = registry.byRef.get(ref(key, members.format));
  const given = format?.binding?.kind === bindings.value ? format.binding.value : undefined;
  const applied = format?.state === states.left_out ? appliedFormat(document, members.format) : given;
  if (format === undefined || applied === undefined) return;
  const wrong = files.find(({ accepted }) => !accepted.some((name) => sameName(name, String(applied))));
  if (wrong === undefined) return;
  const [only, ...others] = common(files);
  if (given !== undefined || only === undefined || others.length) formInvalid(format.ref, interleave(reasons.wrong, [wrong.path, wrong.accepted.join(texts.list_separator), String(applied)]));
  registry.replace({ ...format, state: states.fixed, binding: { kind: bindings.value, value: only }, mapped_from: wrong.path });
}
