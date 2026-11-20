import { retiredError } from "../catalog/retired.js";
import { createOperationCatalog, type OperationCatalog } from "../catalog/index.js";
import { createOperationExecutor, documentedScopes, executorSettings, holdsAny } from "../execution/index.js";
import type { OperationExecutor, ProviderPolicy } from "../ports/index.js";
import { readCredentialBindings } from "../storage/bindings.js";
import { createDownloadWriter } from "../storage/downloads.js";
import { createFileReader } from "../storage/local.js";
import type { OperationCredentialSource } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { compositionConfig } from "./config.js";
import { isLoaded, loadGaps, loadKin, loadValueSources, type GapLayer, type KinLayer, type ValueSourceLayer } from "../sources/index.js";
import type { PlanningCorpus } from "../planning/index.js";
import { createPlanningCorpus } from "./planning.js";
import { createRunner, createRunStore, type Runner } from "../runs/index.js";

export interface CorpusCompositionInput {
  readonly corpus_root: string;
  readonly user_root?: string;
  readonly downloads_root: string;
  readonly files_root?: string;
  readonly credentials: OperationCredentialSource;
  readonly fetch?: typeof fetch;
}

export interface CorpusComposition {
  readonly catalog: OperationCatalog;
  readonly executor: OperationExecutor;
  readonly sources: ValueSourceLayer;
  readonly kin: KinLayer;
  readonly gaps: GapLayer;
  readonly planning: PlanningCorpus;
  readonly runner: Runner;
  close(): void;
}

const policies: Readonly<Record<string, Readonly<Record<string, unknown>>>> = compositionConfig.wire_policies.operations;

export async function createCorpusComposition(input: CorpusCompositionInput): Promise<CorpusComposition> {
  let names: readonly { readonly name: string; readonly value: string }[] = [];
  const catalog = await createOperationCatalog({ root: input.corpus_root, names: () => names });
  const sources = await loadValueSources(catalog.readText, catalog.list().filter((entry) => entry.retired === undefined).map((entry) => ({ id: entry.id, plane: entry.plane, reference_id: entry.reference_id })));
  const named = new Map<string, { name: string; value: string }>();
  for (const entry of catalog.list()) {
    const loaded = sources.operation(entry.id);
    if (!isLoaded(loaded)) continue;
    const meanings = [...loaded.document.members.map((member) => member.meanings), ...(loaded.document.lists ?? []).flatMap((list) => list.conditions.map((condition) => condition.meanings))];
    for (const map of meanings) for (const [value, list] of Object.entries(map ?? {})) for (const name of list) named.set(value + shared.paths.separator + name, { name, value });
  }
  names = [...named.values()];
  const bindings = input.user_root === undefined ? undefined : await readCredentialBindings(input.user_root);
  const executor = createOperationExecutor({
    ...executorSettings,
    catalog: {
      async resolve(provider, id) {
        const entry = catalog.entry([provider, id].join(shared.paths.separator));
        if (entry.retired !== undefined) throw retiredError(entry.id, entry.retired);
        const policy = policies[entry.id];
        return policy === undefined ? entry : { ...entry, wire_policy: policy };
      },
      readText: catalog.readText,
    },
    credentials: input.credentials,
    downloads: createDownloadWriter(input.downloads_root),
    files: createFileReader(input.files_root),
    encodings: (id) => {
      const loaded = sources.operation(id);
      return isLoaded(loaded) ? loaded.document.members.flatMap((member) => member.encoded === undefined ? [] : [{ member: member.member, ...member.encoded }]) : undefined;
    },
    ...(bindings === undefined ? {} : { bindings }),
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
  });
  const kin = await loadKin(catalog.readText, catalog.list().map((entry) => ({ id: entry.id, effect: entry.effect, retired: entry.retired !== undefined })), sources);
  const gaps = await loadGaps(catalog.readText, catalog.list().map((entry) => ({ id: entry.id, retired: entry.retired !== undefined })));
  const enabled = async (id: string): Promise<boolean> => {
    const entry = catalog.list().find((candidate) => candidate.id === id);
    const provider = entry === undefined ? undefined : executorSettings.providers[entry.provider as keyof typeof executorSettings.providers] as ProviderPolicy | undefined;
    if (entry === undefined || provider === undefined) return false;
    if (provider.optional !== true) return true;
    const granted = await input.credentials.optional?.(provider.resource);
    return granted !== undefined && holdsAny(await documentedScopes(catalog.readText, entry.contract_path), granted);
  };
  const planning = createPlanningCorpus(catalog, executor, sources, kin, enabled, bindings);
  const store = createRunStore();
  const runner = createRunner({ corpus: planning, invoker: executor.invoker, store });
  return Object.freeze({ catalog, executor, sources, kin, gaps, planning, runner, close: () => store.clear() });
}
