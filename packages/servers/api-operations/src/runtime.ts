import { runtimeConfig } from "./config.js";
import { ApiOperationsError, validInvocationContext, type GapLayer, type InvocationContext, type OperationCatalog, type OperationExecutor, type ValueSourceLayer } from "@spotultra/server-core";
import { composeClose, createCorpusComposition, type CorpusCompositionInput } from "./composition/corpus.js";
import type { PlanningCorpus } from "./planning/index.js";
import type { Runner } from "./runs/index.js";

export interface ApiOperationsRuntimeInput extends CorpusCompositionInput {
  readonly instructions_root?: string;
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationContext>;
}

export interface ApiOperationsRuntime {
  readonly catalog: OperationCatalog;
  readonly executor: OperationExecutor;
  readonly sources: ValueSourceLayer;
  readonly gaps: GapLayer;
  readonly planning: PlanningCorpus;
  readonly runner: Runner;
  readonly instructions_root?: string;
  invocation(signal?: AbortSignal): Promise<InvocationContext>;
  close(): Promise<void>;
}

const { errors } = runtimeConfig;

export async function createApiOperationsRuntime(input: ApiOperationsRuntimeInput): Promise<ApiOperationsRuntime> {
  const composition = await createCorpusComposition(input);
  const { catalog, executor, sources, gaps, planning, runner } = composition;
  let closed = false;
  let executorClosing: Promise<void> | undefined;
  const close = composeClose(composition.close, () => executorClosing ??= executor.close());
  return Object.freeze({
    catalog,
    executor,
    sources,
    gaps,
    planning,
    runner,
    ...(input.instructions_root === undefined ? {} : { instructions_root: input.instructions_root }),
    async invocation(signal?: AbortSignal): Promise<InvocationContext> {
      signal?.throwIfAborted();
      if (closed) throw new ApiOperationsError(errors.closed.code, errors.closed.message);
      const context = await input.invocation(signal);
      signal?.throwIfAborted();
      if (!validInvocationContext(context)) throw new ApiOperationsError(errors.identity_invalid.code, errors.identity_invalid.message);
      return Object.freeze({ tenant_id: context.tenant_id.toLowerCase(), account_id: context.account_id });
    },
    close(): Promise<void> {
      closed = true;
      return close();
    },
  });
}
