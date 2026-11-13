import { createOperationCatalog, type OperationCatalog } from "../catalog/index.js";
import { createOperationExecutor, executorSettings } from "../execution/index.js";
import type { OperationExecutor } from "../ports/index.js";
import { createLocalOperationArtifactStore } from "../storage/artifacts.js";
import { readCredentialBindings } from "../storage/bindings.js";
import type { OperationCredentialSource } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { compositionConfig } from "./config.js";

export interface CorpusCompositionInput {
  readonly corpus_root: string;
  readonly user_root: string;
  readonly runtime_root: string;
  readonly credentials: OperationCredentialSource;
  readonly fetch?: typeof fetch;
}

export interface CorpusComposition {
  readonly catalog: OperationCatalog;
  readonly executor: OperationExecutor;
}

const policies: Readonly<Record<string, Readonly<Record<string, unknown>>>> = compositionConfig.wire_policies.operations;

export async function createCorpusComposition(input: CorpusCompositionInput): Promise<CorpusComposition> {
  const catalog = await createOperationCatalog({ root: input.corpus_root });
  const executor = createOperationExecutor({
    ...executorSettings,
    catalog: {
      async resolve(provider, id) {
        const entry = catalog.entry([provider, id].join(shared.paths.separator));
        const policy = policies[entry.id];
        return policy === undefined ? entry : { ...entry, wire_policy: policy };
      },
      readText: catalog.readText,
    },
    credentials: input.credentials,
    artifacts: createLocalOperationArtifactStore(input.runtime_root),
    bindings: await readCredentialBindings(input.user_root),
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
  });
  return Object.freeze({ catalog, executor });
}
