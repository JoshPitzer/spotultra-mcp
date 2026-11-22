import { retiredError } from "../catalog/retired.js";
import { createOperationExecutor, executorSettings } from "../execution/index.js";
import type { OperationCredentialSource, OperationExecutor, OperationExecutorInput } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { isLoaded } from "../sources/index.js";
import { createDownloadWriter } from "../storage/downloads.js";
import { createFileReader } from "../storage/local.js";
import { assemblyConfig } from "./config.js";
import type { OperationCorpus } from "./corpus.js";

export interface CorpusExecutorInput {
  readonly corpus: OperationCorpus;
  readonly downloads_root: string;
  readonly files_root?: string;
  readonly credentials: OperationCredentialSource;
  readonly bindings?: NonNullable<OperationExecutorInput["bindings"]>;
  readonly lifecycle?: OperationExecutorInput["lifecycle"];
  readonly fetch?: typeof fetch;
}

const policies: Readonly<Record<string, Readonly<Record<string, unknown>>>> = assemblyConfig.wire_policies.operations;

export function createCorpusExecutor(input: CorpusExecutorInput): OperationExecutor {
  const { catalog, sources } = input.corpus;
  return createOperationExecutor({
    ...executorSettings,
    ...(input.lifecycle === undefined ? {} : { lifecycle: input.lifecycle }),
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
    ...(input.bindings === undefined ? {} : { bindings: input.bindings }),
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
  });
}
