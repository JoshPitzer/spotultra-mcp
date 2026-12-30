import { KEYS, type ItemDefinition } from "@spotultra/server-core";
import type { PlanInputRegistry } from "./build-state.js";
import { bindings } from "./codes.js";
import { definitionMembers, leaves } from "./input-facts.js";
import { ref, type StepContext } from "./step-context.js";
import type { PlanningCorpus } from "./types.js";

interface StatedFiles {
  readonly definition: ItemDefinition;
  readonly formatMember: string;
  readonly ref: string;
  readonly paths: readonly string[];
}

export async function statedFiles(corpus: Pick<PlanningCorpus, "itemDefinition">, registry: Pick<PlanInputRegistry, "byRef">, { key, loaded: { document } }: StepContext): Promise<StatedFiles | undefined> {
  const content = document[KEYS.content]?.find((entry) => entry[KEYS.definition_ref] !== undefined);
  const id = content?.[KEYS.definition_ref];
  if (content === undefined || id === undefined) return undefined;
  const members = definitionMembers(content[KEYS.input]);
  const paths = registry.byRef.get(ref(key, members.path));
  if (paths?.binding?.kind !== bindings.value) return undefined;
  const definition = await corpus.itemDefinition(id);
  return "problem" in definition ? undefined : { definition, formatMember: members.format, ref: paths.ref, paths: leaves(paths.binding.value).map(String) };
}
