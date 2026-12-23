import { createWriteRecord, retainOperationDispatcher, type InvocationContext, type JsonObject } from "@spotultra/server-core";
import { loadLanguages } from "./languages/load.js";
import { resultsConfig } from "./results/config.js";
import { createResultStore, type SavedResult } from "./results/store.js";
import { viewResult, type ViewRequest } from "./results/view.js";
import type { OperationDependencies } from "./running/operation.js";
import { runStatement, type RunRequest } from "./running/run.js";
import type { ToolDependencies } from "./running/tool.js";
import { sharedConfig } from "./shared/config.js";
import { errors, QueryError, refuse } from "./shared/errors.js";

export interface QueryCapabilityInput extends OperationDependencies {
  readonly upstream_tools: ToolDependencies["tools"];
}

export type QueryRequest = RunRequest & ViewRequest;

export interface ReadRequest extends ViewRequest {
  readonly result: string;
}

export interface QueryCapability {
  run(request: QueryRequest, context: InvocationContext, signal?: AbortSignal): Promise<JsonObject>;
  read(request: ReadRequest, context: InvocationContext, signal?: AbortSignal): Promise<JsonObject>;
  close(): Promise<void>;
}

export async function createQueryCapability(input: QueryCapabilityInput): Promise<QueryCapability> {
  const { upstream_tools: tools, ...operations } = input;
  const languages = await loadLanguages(input.corpus.catalog, sharedConfig.languages);
  const results = createResultStore(input.downloads_root);
  const writes = createWriteRecord(input.uncertain_root);
  const dispatcher = retainOperationDispatcher();
  const closing = new AbortController();
  const pending = new Set<Promise<unknown>>();
  const dependencies = { ...operations, tools, writes, languages, results };

  function held<T>(work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const started = work(AbortSignal.any([closing.signal, ...(signal === undefined ? [] : [signal])]));
    const release = (): void => { pending.delete(started); };
    pending.add(started);
    started.then(release, release);
    return started;
  }

  async function shown(saved: SavedResult, request: ViewRequest, beside: JsonObject, signal: AbortSignal): Promise<JsonObject> {
    try { return { ...await viewResult(results, saved, request, signal), ...beside }; }
    catch (error) {
      if (!(error instanceof QueryError)) throw error;
      throw new QueryError(error.code, error.message, error.details, { [resultsConfig.reply.result]: saved.handle, ...beside });
    }
  }

  return Object.freeze({
    run: (request: QueryRequest, context: InvocationContext, signal?: AbortSignal) => held(async (active) => {
      const { saved, beside } = await runStatement(dependencies, request, context, active);
      return shown(saved, request, beside, active);
    }, signal),
    read: (request: ReadRequest, context: InvocationContext, signal?: AbortSignal) => held(async (active) => viewResult(results, results.find(request.result, context) ?? refuse(errors.result_unknown), request, active), signal),
    async close() {
      closing.abort();
      await Promise.allSettled([...pending]);
      results.close();
      writes.close();
      await dispatcher.close();
    },
  });
}
