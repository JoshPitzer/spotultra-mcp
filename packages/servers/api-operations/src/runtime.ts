import runtimeConfig from "../config/runtime.json" with { type: "json" };
import type { OperationCatalog } from "./catalog/index.js";
import { createCorpusComposition } from "./composition/corpus.js";
import type { OperationExecutor } from "./ports/index.js";
import { shared } from "./shared/config.js";
import { ApiOperationsError } from "./shared/errors.js";
import { pattern } from "./shared/pattern.js";
import type { InvocationContext, OperationCredentialSource } from "./ports/index.js";
import type { GapLayer, ValueSourceLayer } from "./sources/index.js";
import type { PlanningCorpus } from "./planning/index.js";
import type { Runner } from "./runs/index.js";

export interface ApiOperationsRuntimeInput {
  readonly corpus_root: string;
  readonly user_root?: string;
  readonly downloads_root: string;
  readonly files_root?: string;
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationContext>;
  readonly credentials: OperationCredentialSource;
  readonly fetch?: typeof fetch;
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

const tenantId = pattern(shared.patterns.uuid);
const controlCharacters = pattern(shared.patterns.control_characters);
const { errors } = runtimeConfig;

function validContext(context: InvocationContext | undefined): context is InvocationContext {
  return !!context && typeof context.tenant_id === "string" && tenantId.test(context.tenant_id) && typeof context.account_id === "string"
    && context.account_id.length > 0 && context.account_id.length <= runtimeConfig.account_id_max_length && !controlCharacters.test(context.account_id);
}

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
      if (!validContext(context)) throw new ApiOperationsError(errors.identity_invalid.code, errors.identity_invalid.message);
      return Object.freeze({ tenant_id: context.tenant_id.toLowerCase(), account_id: context.account_id });
    },
    close(): Promise<void> {
      composition.close();
      closing ??= executor.close();
      return closing;
    },
  });
}
