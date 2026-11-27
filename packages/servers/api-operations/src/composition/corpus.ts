import { createCorpusExecutor, createSpool, documentedScopes, executorSettings, holdsAny, loadGaps, loadKin, loadOperationCorpus, readCredentialBindings, type GapLayer, type KinLayer, type OperationCatalog, type OperationCredentialSource, type OperationExecutor, type OperationSpool, type ProviderPolicy, type ValueSourceLayer } from "@spotultra/server-core";
import type { PlanningCorpus } from "../planning/index.js";
import { createPlanningCorpus } from "./planning.js";
import { createRunDisk, createRunner, createRunStore, expiresAt, removeExpired, type Runner } from "../runs/index.js";

export interface CorpusCompositionInput {
  readonly corpus_root: string;
  readonly user_root?: string;
  readonly downloads_root: string;
  readonly files_root?: string;
  readonly spool_root?: string;
  readonly spooled?: (value: string) => boolean;
  readonly runs_root?: string;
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
  readonly spool?: OperationSpool;
  close(): void;
}

export async function createCorpusComposition(input: CorpusCompositionInput): Promise<CorpusComposition> {
  const corpus = await loadOperationCorpus({ corpus_root: input.corpus_root });
  const { catalog, sources } = corpus;
  const spool = createSpool(input.spool_root, input.spooled);
  const bindings = input.user_root === undefined ? undefined : await readCredentialBindings(input.user_root);
  const executor = createCorpusExecutor({
    corpus,
    downloads_root: input.downloads_root,
    ...(input.files_root === undefined ? {} : { files_root: input.files_root }),
    ...(spool === undefined ? {} : { spool }),
    credentials: input.credentials,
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
  const disk = input.runs_root === undefined ? undefined : createRunDisk(input.runs_root);
  const started = Date.now();
  const kept = disk === undefined ? [] : await removeExpired(disk, started);
  const store = createRunStore(Date.now, (id) => { void disk?.remove(id).catch(() => undefined); });
  for (const record of kept) store.known(record.run_id, record.owner, expiresAt(record, started), record.start_token);
  const runner = createRunner({ corpus: planning, invoker: executor.invoker, store, ...(disk === undefined ? {} : { disk }) });
  return Object.freeze({ catalog, executor, sources, kin, gaps, planning, runner, ...(spool === undefined ? {} : { spool }), close: () => {
    runner.close();
    store.clear();
  } });
}
