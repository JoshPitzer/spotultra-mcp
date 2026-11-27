import { ApiOperationsError, createReplacingWriter, loadOperationCorpus, pattern, shared, type InvocationContext, type JsonObject, type OperationCredentialSource, WorkRegistry } from "@spotultra/server-core";
import identity from "../config/server/identity.json" with { type: "json" };
import { checkOperations } from "./operations/table.js";
import { SubjectLocks } from "./outcomes/store.js";
import { errors, refuse, stepError } from "./shared/errors.js";
import type { Environment } from "./work/steps.js";

export interface CliRuntimeInput {
  readonly corpus_root: string;
  readonly catalog_root?: string;
  readonly downloads_root?: string;
  readonly user_root?: string;
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationContext>;
  readonly credentials: OperationCredentialSource;
  readonly redact: (value: JsonObject) => JsonObject;
  readonly fetch?: typeof fetch;
}

export interface CliRuntime {
  readonly environment: Environment;
  close(): Promise<void>;
}

const tenantId = pattern(shared.patterns.uuid);
const controlCharacters = pattern(shared.patterns.control_characters);

function validContext(context: InvocationContext | undefined): context is InvocationContext {
  return !!context && typeof context.tenant_id === "string" && tenantId.test(context.tenant_id) && typeof context.account_id === "string"
    && context.account_id.length > 0 && context.account_id.length <= identity.account_id_max_length && !controlCharacters.test(context.account_id);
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
    credentials: input.credentials,
    redact: input.redact,
    downloads: createReplacingWriter(input.downloads_root),
    catalog: input.catalog_root,
    locks: new SubjectLocks(),
    registry,
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    async invocation() {
      if (closed) refuse(errors.closed);
      const context = await input.invocation();
      if (!validContext(context)) {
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
