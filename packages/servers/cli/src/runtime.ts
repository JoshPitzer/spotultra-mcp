import { ApiOperationsError, createReplacingWriter, loadOperationCorpus, validInvocationContext, type InvocationContext, type JsonObject, type OperationCredentialSource, WorkRegistry } from "@spotultra/server-core";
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
  readonly sleep?: Environment["sleep"];
}

export interface CliRuntime {
  readonly environment: Environment;
  close(): Promise<void>;
}

export async function createCliRuntime(input: CliRuntimeInput): Promise<CliRuntime> {
  if (input.catalog_root === undefined || input.downloads_root === undefined) refuse(errors.roots_missing);
  const corpus = await loadOperationCorpus({ corpus_root: input.corpus_root });
  const identities = checkOperations(corpus.catalog);
  let closed = false;
  const registry = new WorkRegistry();
  const environment: Environment = {
    corpus,
    identities,
    ...(input.uncertain_root === undefined ? {} : { uncertain_root: input.uncertain_root }),
    credentials: input.credentials,
    redact: input.redact,
    downloads: createReplacingWriter(input.downloads_root),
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
  };
  return Object.freeze({
    environment,
    async close() {
      closed = true;
    },
  });
}
