import { finishedRunRetentionMs } from "./run-retention.js";
import { loadApiLayers } from "./layers.js";
import { createCorpusExecutor, createSpool, documentedScopes, executorSettings, holdsAny, loadOperationCorpus, readCredentialBindings, type GapLayer, type KinLayer, type OperationCatalog, type OperationCredentialSource, type OperationExecutor, type OperationFileReader, type ProviderPolicy, type SpoolRegistry, type ValueSourceLayer } from "@spotultra/server-core";
import type { PlanningCorpus } from "../planning/index.js";
import { createAcceptedReads } from "./accepted.js";
import { createPlanningCorpus } from "./planning.js";
import { expiresAt } from "../runs/lifetime.js";
import { removeExpired } from "../runs/retention.js";
import { createRunDisk, createRunner, createRunStore, type Runner, type RunnerDependencies } from "../runs/index.js";

export interface CorpusCompositionInput {
  readonly corpus_root: string;
  readonly user_root?: string;
  readonly uncertain_root?: string;
  readonly downloads_root: string;
  readonly files_root?: string;
  readonly files?: OperationFileReader;
  readonly spool_root?: string;
  readonly spool_registry?: SpoolRegistry;
  readonly runs_root?: string;
  readonly credentials: OperationCredentialSource;
  readonly fetch?: typeof fetch;
  readonly sleep?: RunnerDependencies["sleep"];
  readonly wait?: RunnerDependencies["wait"];
  readonly wait_limit?: RunnerDependencies["waitLimit"];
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

export async function createCorpusComposition(input: CorpusCompositionInput): Promise<CorpusComposition> {
  const retentionMs = await finishedRunRetentionMs(input.user_root);
  const corpus = await loadOperationCorpus({ corpus_root: input.corpus_root });
  const { catalog, sources } = corpus;
  const spool = createSpool(input.spool_root, input.spool_registry);
  const bindings = input.user_root === undefined ? undefined : await readCredentialBindings(input.user_root);
  const uncertainRoot = input.uncertain_root ?? input.runs_root;
  const executor = createCorpusExecutor({
    corpus,
    downloads_root: input.downloads_root,
    ...(uncertainRoot === undefined ? {} : { uncertain_root: uncertainRoot }),
    ...(input.files === undefined ? {} : { files: input.files }),
    ...(input.files_root === undefined ? {} : { files_root: input.files_root }),
    ...(spool === undefined ? {} : { spool }),
    credentials: input.credentials,
    ...(bindings === undefined ? {} : { bindings }),
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    ...(input.sleep === undefined ? {} : { sleep: input.sleep }),
  });
  const { kin, gaps } = await loadApiLayers(corpus);
  const enabled = async (id: string): Promise<boolean> => {
    const entry = catalog.list().find((candidate) => candidate.id === id);
    const provider = entry === undefined ? undefined : executorSettings.providers[entry.provider as keyof typeof executorSettings.providers] as ProviderPolicy | undefined;
    if (entry === undefined || provider === undefined) return false;
    if (provider.optional !== true) return true;
    const granted = await input.credentials.optional?.(provider.resource);
    return granted !== undefined && holdsAny(await documentedScopes(catalog.readText, entry.contract_path), granted);
  };
  const planning = createPlanningCorpus(catalog, executor, sources, kin, enabled, bindings);
  const disk = input.runs_root === undefined ? undefined : createRunDisk(input.runs_root, retentionMs);
  const started = Date.now();
  const kept = disk === undefined ? [] : await removeExpired(disk, started);
  const store = createRunStore(Date.now, (id) => { void disk?.remove(id, Date.now()).catch(() => undefined); }, retentionMs);
  for (const record of kept) store.known(record.run_id, record.owner, expiresAt(record, retentionMs), record.start_token);
  const acceptedReads = createAcceptedReads(catalog, planning.operation);
  const runner = createRunner({ acceptedReads, corpus: planning, invoker: executor.invoker, store, ...(disk === undefined ? {} : { disk }), ...(input.sleep === undefined ? {} : { sleep: input.sleep }), ...(input.wait === undefined ? {} : { wait: input.wait }), ...(input.wait_limit === undefined ? {} : { waitLimit: input.wait_limit }) });
  return Object.freeze({ catalog, executor, sources, kin, gaps, planning, runner, close: () => {
    runner.close();
    store.clear();
  } });
}
