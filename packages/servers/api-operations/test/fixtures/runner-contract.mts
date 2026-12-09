import type { ApiOperationsRuntime } from "../../dist/src/runtime.js";
import { createApiOperationsServer } from "../../dist/src/server/index.js";
import { createRunner, type RunnerDependencies } from "../../dist/src/runs/index.js";
import type { CorpusComposition } from "../../dist/src/composition/corpus.js";

const legacy: ApiOperationsRuntime["runner"] = {
  handle: async (_request, context, _signal) => ({ account_id: context.account_id }),
  idle: async () => {},
  close() {},
};
const asynchronous: ApiOperationsRuntime["runner"] = { ...legacy, close: async () => {} };
createApiOperationsServer({ ...{} as ApiOperationsRuntime, runner: legacy });
createApiOperationsServer({ ...{} as ApiOperationsRuntime, runner: asynchronous });
const owned: Promise<void> = createRunner({} as RunnerDependencies).close();
const composition = {} as CorpusComposition;
const runnerCompletion: Promise<void> = composition.runner.close();
const compositionCompletion: Promise<void> = composition.close();
void [owned, runnerCompletion, compositionCompletion];
