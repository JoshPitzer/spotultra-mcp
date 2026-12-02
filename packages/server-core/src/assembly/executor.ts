import { retiredError } from "../catalog/retired.js";
import { createOperationExecutor as assembleExecutor, executorSettings } from "../execution/index.js";
import type { OperationCredentialSource, OperationExecutor, OperationExecutorInput, OperationFormResolver, OperationFileReader, OperationSpool } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { isLoaded, KEYS, refusedValues, requestMember } from "../sources/index.js";
import { createDownloadWriter } from "../storage/downloads.js";
import { createFileReader } from "../storage/local.js";
import { createUncertainWrites } from "../storage/uncertain-writes.js";
import { createSavedResultStore } from "../storage/results.js";
import { assemblyConfig } from "./config.js";
import type { OperationCorpus } from "./corpus.js";

export interface CorpusExecutorInput {
  readonly corpus: OperationCorpus;
  readonly downloads_root: string;
  readonly uncertain_root?: string;
  readonly files_root?: string;
  readonly files?: OperationFileReader;
  readonly spool?: OperationSpool;
  readonly credentials: OperationCredentialSource;
  readonly bindings?: NonNullable<OperationExecutorInput["bindings"]>;
  readonly lifecycle?: OperationExecutorInput["lifecycle"];
  readonly fetch?: typeof fetch;
  readonly sleep?: OperationExecutorInput["sleep"];
}

const policies: Readonly<Record<string, Readonly<Record<string, unknown>>>> = assemblyConfig.wire_policies.operations;

export function createOperationExecutor(input: OperationExecutorInput, uncertainRoot?: string): OperationExecutor & OperationFormResolver {
  return assembleExecutor(input, requestMember, createSavedResultStore(input.limits, input.now), createUncertainWrites(uncertainRoot));
}

export function createCorpusExecutor(input: CorpusExecutorInput): OperationExecutor & OperationFormResolver {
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
    files: input.files ?? createFileReader(input.files_root),
    ...(input.spool === undefined ? {} : { spool: input.spool }),
    encodings: (id) => {
      const loaded = sources.operation(id);
      return isLoaded(loaded) ? loaded.document[KEYS.members].flatMap((member) => {
        const encoded = member[KEYS.encoded];
        return encoded === undefined ? [] : [{ member: member[KEYS.member], as: encoded[KEYS.as], when: { member: encoded[KEYS.when][KEYS.member], values: encoded[KEYS.when][KEYS.values] } }];
      }) : undefined;
    },
    refusalValues: (id) => {
      const loaded = sources.operation(id);
      return isLoaded(loaded) ? (loaded.document[KEYS.service_refusals] ?? []).flatMap((rule) => rule[KEYS.values]) : [];
    },
    refusals: (id, values) => {
      const loaded = sources.operation(id);
      return isLoaded(loaded) ? refusedValues(loaded.document, values) : undefined;
    },
    ...(input.bindings === undefined ? {} : { bindings: input.bindings }),
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    ...(input.sleep === undefined ? {} : { sleep: input.sleep }),
  }, input.uncertain_root);
}
