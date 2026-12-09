import { runtimeConfig } from "./config.js";
import { ApiOperationsError, validInvocationContext, type GapLayer, type InvocationContext, type OperationCatalog, type OperationExecutor, type ValueSourceLayer } from "@spotultra/server-core";
import { createCorpusComposition, type CorpusCompositionInput } from "./composition/corpus.js";
import type { PlanningCorpus } from "./planning/index.js";
import type { Runner } from "./runs/index.js";

export interface ApiOperationsRuntimeInput extends CorpusCompositionInput {
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationContext>;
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
  let compositionClosing: Promise<void> | undefined;
  let executorClosing: Promise<void> | undefined;
  let pending = false;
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
      const current = composition.close();
      if (current !== compositionClosing) {
        compositionClosing = current;
        if (!pending) {
          pending = true;
          closing = (async () => {
            try {
              let observed: Promise<void>;
              do {
                observed = compositionClosing!;
                try { await observed; }
                finally { executorClosing ??= executor.close(); await executorClosing; }
              } while (observed !== compositionClosing);
            } finally { pending = false; }
          })();
        }
      }
      return closing!;
    },
  });
}
