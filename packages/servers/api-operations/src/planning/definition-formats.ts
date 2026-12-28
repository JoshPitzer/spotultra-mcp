import { interleave, isOmittedValue, KEYS, type ItemDefinition, type JsonValue, type ValueSourceDocument } from "@spotultra/server-core";
import type { PlanInputRegistry } from "./build-state.js";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { brokenNames, placedNames } from "./definition-paths.js";
import { definitionMembers, leaves } from "./input-facts.js";
import { formInvalid } from "./request.js";
import { ref, type StepContext } from "./step-context.js";
import type { PlanningCorpus } from "./types.js";
import { sameName } from "./words.js";

const { errors, refs, texts } = planningConfig;
const { definition_format: reasons } = errors.reasons;

function formatsOf(definition: ItemDefinition, path: string): readonly string[] {
  const stated = definition.parts.filter((part) => placedNames(String(part[KEYS.path]), path) !== undefined).map((part) => part[refs.replies.formats]);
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

interface StatedFiles {
  readonly definition: ItemDefinition;
  readonly formatMember: string;
  readonly ref: string;
  readonly paths: readonly string[];
}

async function statedFiles(corpus: Pick<PlanningCorpus, "itemDefinition">, registry: Pick<PlanInputRegistry, "byRef">, { key, loaded: { document } }: StepContext): Promise<StatedFiles | undefined> {
  const content = document[KEYS.content]?.find((entry) => entry[KEYS.definition_ref] !== undefined);
  const id = content?.[KEYS.definition_ref];
  if (content === undefined || id === undefined) return undefined;
  const members = definitionMembers(content[KEYS.input]);
  const paths = registry.byRef.get(ref(key, members.path));
  if (paths?.binding?.kind !== bindings.value) return undefined;
  const definition = await corpus.itemDefinition(id);
  return "problem" in definition ? undefined : { definition, formatMember: members.format, ref: paths.ref, paths: leaves(paths.binding.value).map(String) };
}

export async function checkDefinitionNames(corpus: Pick<PlanningCorpus, "itemDefinition">, registry: Pick<PlanInputRegistry, "byRef">, context: StepContext): Promise<void> {
  const stated = await statedFiles(corpus, registry, context);
  if (stated === undefined) return;
  const misnamed = stated.paths.map((path) => brokenNames(stated.definition, path)).filter((says) => says !== undefined);
  if (misnamed.length) formInvalid(stated.ref, misnamed.join(errors.reasons.definition_name.between) + errors.reasons.definition_name.outcome);
}

export async function checkDefinitionFormats(corpus: Pick<PlanningCorpus, "itemDefinition">, registry: Pick<PlanInputRegistry, "byRef" | "replace">, context: StepContext): Promise<void> {
  const stated = await statedFiles(corpus, registry, context);
  if (stated === undefined) return;
  const { definition, formatMember } = stated;
  const files = stated.paths.map((path) => ({ path, accepted: formatsOf(definition, path) })).filter(({ accepted }) => accepted.length > 0);
  const clashing = apart(files);
  if (clashing.length) formInvalid(stated.ref, interleave(reasons.apart, [clashing.map(fileText).join(texts.list_separator)]));
  const format = registry.byRef.get(ref(context.key, formatMember));
  const given = format?.binding?.kind === bindings.value ? format.binding.value : undefined;
  const applied = format?.state === states.left_out ? appliedFormat(context.loaded.document, formatMember) : given;
  if (format === undefined || applied === undefined) return;
  const wrong = files.find(({ accepted }) => !accepted.some((name) => sameName(name, String(applied))));
  if (wrong === undefined) return;
  const [only, ...others] = common(files);
  if (given !== undefined || only === undefined || others.length) formInvalid(format.ref, interleave(reasons.wrong, [wrong.path, wrong.accepted.join(texts.list_separator), String(applied)]));
  registry.replace({ ...format, state: states.fixed, binding: { kind: bindings.value, value: only }, mapped_from: wrong.path });
}
