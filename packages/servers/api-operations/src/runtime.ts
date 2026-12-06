import { runtimeConfig } from "./config.js";
import { ApiOperationsError, validInvocationContext, type GapLayer, type InvocationContext, type OperationCatalog, type OperationFileReader, type OperationCredentialSource, type OperationExecutor, type SpoolRegistry, type ValueSourceLayer } from "@spotultra/server-core";
import { createCorpusComposition, type CorpusCompositionInput } from "./composition/corpus.js";
import type { PlanningCorpus } from "./planning/index.js";
import type { Runner } from "./runs/index.js";

export interface ApiOperationsRuntimeInput {
  readonly corpus_root: string;
  readonly user_root?: string;
  readonly uncertain_root?: string;
  readonly downloads_root: string;
  readonly files_root?: string;
  readonly files?: OperationFileReader;
  readonly spool_root?: string;
  readonly spool_registry?: SpoolRegistry;
  readonly runs_root?: string;
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationContext>;
  readonly credentials: OperationCredentialSource;
  readonly fetch?: typeof fetch;
  readonly sleep?: CorpusCompositionInput["sleep"];
  readonly wait?: CorpusCompositionInput["wait"];
  readonly wait_limit?: CorpusCompositionInput["wait_limit"];
}

export interface ApiOperationsRuntime {
  readonly catalog: OperationCatalog;
  readonly executor: OperationExecutor;
  readonly sources: ValueSourceLayer;
  readonly gaps: GapLayer;
  readonly planning: PlanningCorpus;
  readonly runner: Runner;
  invocation(signal?: AbortSignal): Promise<InvocationContext>;
  close(): Promise<void>;
}

const { errors } = runtimeConfig;

export async function createApiOperationsRuntime(input: ApiOperationsRuntimeInput): Promise<ApiOperationsRuntime> {
  const composition = await createCorpusComposition(input);
  const { catalog, executor, sources, gaps, planning, runner } = composition;
  let closing: Promise<void> | undefined;
  return Object.freeze({
    catalog,
    executor,
    sources,
    gaps,
    planning,
    runner,
    async invocation(signal?: AbortSignal): Promise<InvocationContext> {
      signal?.throwIfAborted();
      if (closing !== undefined) throw new ApiOperationsError(errors.closed.code, errors.closed.message);
      const context = await input.invocation(signal);
      signal?.throwIfAborted();
      if (!validInvocationContext(context)) throw new ApiOperationsError(errors.identity_invalid.code, errors.identity_invalid.message);
      return Object.freeze({ tenant_id: context.tenant_id.toLowerCase(), account_id: context.account_id });
    },
    close(): Promise<void> {
      composition.close();
      closing ??= executor.close();
      return closing;
    },
  });
}
