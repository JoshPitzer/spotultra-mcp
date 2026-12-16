import { ApiOperationsError, createCorpusExecutor, createReplacingWriter, defaultSleep, classifyOperationState, executorSettings, shared, type TrackingRead, loadOperationCorpus, randomHex, retainOperationDispatcher, validInvocationContext, type InvocationContext, type JsonObject, type OperationCorpus, type OperationCredentialSource, type Sleep } from "@spotultra/server-core";
import { createPayloadReader } from "./layout/payload-files.js";
import { createDownloadedArtifactReader } from "./operations/artifact-files.js";
import { layoutConfig } from "./layout/config.js";
import { rawFolder } from "./layout/paths.js";
import type { OperationStatusClassifier } from "./operations/lifecycle.js";
import { loadCliPolicies } from "./operations/policies.js";
import { loadRefreshPolicy } from "./operations/refresh-policy.js";
import { loadJobPolicy } from "./operations/job-policy.js";
import { checkOperations } from "./operations/bindings.js";
import { SubjectLocks } from "./outcomes/subject-locks.js";
import { errors, refuse, stepError } from "./shared/errors.js";
import { CliWorkLifetime } from "./work/lifetime.js";
import type { Environment } from "./work/steps.js";

interface CliRuntimeInput {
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

interface CliRuntimeEnvironment extends Environment {
  readonly corpus: OperationCorpus;
  readonly credentials: OperationCredentialSource;
  readonly invocation: () => Promise<InvocationContext>;
  readonly uncertain_root?: string;
  readonly fetch?: typeof fetch;
  readonly sleep?: Sleep;
}

export interface CliRuntime {
  readonly environment: CliRuntimeEnvironment;
  readonly run?: <T>(work: () => Promise<T>) => Promise<T>;
  close(): Promise<void>;
}

export async function createCliRuntime(input: CliRuntimeInput): Promise<CliRuntime> {
  if (input.catalog_root === undefined || input.downloads_root === undefined) refuse(errors.roots_missing);
  const corpus = await loadOperationCorpus({ corpus_root: input.corpus_root });
  const policy = corpus.catalog.longRunning;
  if (!policy) refuse(errors.tracking_missing);
  const trackingRead = (target: TrackingRead) => ({
    id: target.id, path: target.path, name: target.name,
    slots: { operation: shared.addresses.locations.path + shared.addresses.location_separator + target.parameter },
  });
  const operationStatus: OperationStatusClassifier = {
    status: trackingRead(policy.status),
    result: trackingRead(policy.result),
    classify: body => classifyOperationState(policy, body),
  };
  const checked = await checkOperations(corpus.catalog, [operationStatus.status, operationStatus.result]);
  const { operations, identities } = checked;
  const policies = await loadCliPolicies(corpus, checked);
  const jobPolicy = await loadJobPolicy(corpus, checked);
  const refreshPolicy = await loadRefreshPolicy(corpus, checked);
  let closed = false;
  const registry = new CliWorkLifetime();
  const downloads = createReplacingWriter(input.downloads_root);
  const environment: CliRuntimeEnvironment = {
    corpus,
    policies,
    operationStatus,
    jobPolicy,
    refreshPolicy,
    polling: { delay: () => executorSettings.lifecycle.default_delay_ms },
    payloads: createPayloadReader(),
    artifacts: createDownloadedArtifactReader(),
    operations,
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
      withSession(filesRoot, work) {
        return registry.run(async () => {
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
        });
      },
    },
  };
  const dispatcher = retainOperationDispatcher();
  return Object.freeze({
    environment,
    run: <T>(work: () => Promise<T>) => registry.run(work),
    close() {
      closed = true;
      return registry.drain().then(() => dispatcher.close());
    },
  });
}
