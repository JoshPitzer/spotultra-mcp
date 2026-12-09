import { ApiOperationsError, createCorpusExecutor, createReplacingWriter, defaultSleep, loadOperationCorpus, randomHex, validInvocationContext, type InvocationContext, type JsonObject, type OperationCorpus, type OperationCredentialSource, type Sleep, WorkRegistry } from "@spotultra/server-core";
import { createPayloadReader } from "./layout/payload-files.js";
import { createDownloadedArtifactReader } from "./operations/artifact-files.js";
import { layoutConfig } from "./layout/config.js";
import { rawFolder } from "./layout/paths.js";
import { checkOperations } from "./operations/table.js";
import { SubjectLocks } from "./outcomes/store.js";
import { errors, refuse, stepError } from "./shared/errors.js";
import type { Environment } from "./work/steps.js";

export interface CliRuntimeInput {
  readonly corpus_root: string;
  readonly catalog_root?: string;
  readonly downloads_root?: string;
  readonly user_root?: string;
  readonly uncertain_root?: string;
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationContext>;
  readonly credentials: OperationCredentialSource;
  readonly redact: (value: JsonObject) => JsonObject;
  readonly fetch?: typeof fetch;
  readonly sleep?: Sleep;
}

export interface CliRuntimeEnvironment extends Environment {
  readonly corpus: OperationCorpus;
  readonly credentials: OperationCredentialSource;
  readonly invocation: () => Promise<InvocationContext>;
  readonly uncertain_root?: string;
  readonly fetch?: typeof fetch;
  readonly sleep?: Sleep;
}

export interface CliRuntime {
  readonly environment: CliRuntimeEnvironment;
  close(): Promise<void>;
}

export async function createCliRuntime(input: CliRuntimeInput): Promise<CliRuntime> {
  if (input.catalog_root === undefined || input.downloads_root === undefined) refuse(errors.roots_missing);
  const corpus = await loadOperationCorpus({ corpus_root: input.corpus_root });
  const identities = checkOperations(corpus.catalog);
  let closed = false;
  const registry = new WorkRegistry();
  const downloads = createReplacingWriter(input.downloads_root);
  const environment: CliRuntimeEnvironment = {
    corpus,
    payloads: createPayloadReader(),
    artifacts: createDownloadedArtifactReader(),
    identities,
    ...(input.uncertain_root === undefined ? {} : { uncertain_root: input.uncertain_root }),
    credentials: input.credentials,
    redact: input.redact,
    downloads,
    catalog: input.catalog_root,
    locks: new SubjectLocks(),
    registry,
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    ...(input.sleep === undefined ? {} : { sleep: input.sleep }),
    async invocation() {
      if (closed) refuse(errors.closed);
      const context = await input.invocation();
      if (!validInvocationContext(context)) {
        const error = stepError(errors.identity_invalid);
        throw new ApiOperationsError(error.code, error.message);
      }
      return Object.freeze({ tenant_id: context.tenant_id.toLowerCase(), account_id: context.account_id });
    },
    sessions: {
      async withSession(filesRoot, work) {
        const raw = rawFolder(randomHex(layoutConfig.raw_folder_bytes));
        const executor = createCorpusExecutor({
          corpus: environment.corpus,
          ...(environment.uncertain_root === undefined ? {} : { uncertain_root: environment.uncertain_root }),
          downloads_root: await environment.downloads.make(raw),
          ...(filesRoot === undefined ? {} : { files_root: filesRoot }),
          credentials: environment.credentials,
          ...(environment.fetch === undefined ? {} : { fetch: environment.fetch }),
          ...(environment.sleep === undefined ? {} : { sleep: environment.sleep }),
        });
        try { return await work({ executor, context: await environment.invocation(), sleep: environment.sleep ?? defaultSleep }); }
        finally {
          await executor.close();
          await environment.downloads.remove(raw);
        }
      },
    },
  };
  return Object.freeze({
    environment,
    async close() {
      closed = true;
    },
  });
}
