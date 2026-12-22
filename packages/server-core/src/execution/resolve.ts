import { contractsConfig } from "../contracts/config.js";
import type { LongRunningPolicy } from "../lifecycle/index.js";
import { acceptedValues, enumChoices, enumRefs, readCorpusEnum } from "../requests/enums.js";
import { loadOperationContractJson, OperationContractError, type LoadedOperationContract } from "../contracts/index.js";
import type { OperationExecutorInput, OperationEntry, ProviderPolicy, RequestEnum } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";
import { digestHex } from "../shared/digest.js";
import { OperationExecutorError } from "./errors.js";

const codes = executionConfig.codes;
const operationId = pattern(executionConfig.addresses.operation_id);

export interface ResolvedOperation {
  readonly entry: OperationEntry;
  readonly contract: LoadedOperationContract;
  readonly enums: ReadonlyMap<number, RequestEnum>;
  readonly provider: ProviderPolicy;
  readonly longRunning?: LongRunningPolicy;
}

export interface OperationResolver {
  load(provider: string, id: string): Promise<ResolvedOperation>;
  providerForPlane(plane: string): string;
}

function refusal(contract: string, error: unknown): Readonly<Record<string, unknown>> {
  if (!(error instanceof OperationContractError)) return { contract };
  return { contract, reason: error.reason, ...(error.path === undefined ? {} : { path: error.path }) };
}

export function createOperationResolver(input: Pick<OperationExecutorInput, "providers" | "contract" | "catalog" | "limits" | "longRunning">): OperationResolver {
  function providerForPlane(plane: string): string {
    const matches = Object.entries(input.providers).filter(([, policy]) => policy.plane === plane);
    if (matches.length !== 1) throw new OperationExecutorError(codes.provider_invalid);
    return matches[0]![0];
  }
  async function load(provider: string, id: string): Promise<ResolvedOperation> {
    const policy = Object.hasOwn(input.providers, provider) ? input.providers[provider] : undefined;
    if (!policy || !operationId.test(id)) throw new OperationExecutorError(shared.codes.operation_not_found);
    const entry = await input.catalog.resolve(provider, id);
    if (entry.provider !== provider || entry.reference_id !== id || entry.plane !== policy.plane) throw new OperationExecutorError(codes.catalog_invalid);
    const text = await input.catalog.readText(entry.contract_path, shared.limits.contract_max_bytes);
    if (digestHex(text) !== entry.contract_sha256) throw new OperationExecutorError(codes.contract_changed);
    let contract: LoadedOperationContract;
    try { contract = loadOperationContractJson(text, input.contract); }
    catch (error) { throw new OperationExecutorError(codes.contract_invalid, refusal(entry.contract_path, error)); }
    if (contract.plane !== entry.plane || contract.spotultraId !== id) throw new OperationExecutorError(codes.contract_invalid);
    const admitted = contract.hostParameters ? policy.origin_patterns !== undefined : policy.origins.includes(new URL(shared.http.origin_prefix + contract.host + contract.path).origin);
    if (!admitted) throw new OperationExecutorError(codes.endpoint_refused);
    const tracked = contract.responseVariants.some(v => v.lifecycle.kind === contractsConfig.grammar.lifecycle_kinds.fabric_core_lro);
    const longRunning = tracked ? input.longRunning : undefined;
    if (tracked && (!longRunning || contract.plane !== longRunning.status.plane || contract.host !== longRunning.status.host)) throw new OperationExecutorError(codes.lifecycle_configuration_required);
    const enums = new Map<number, RequestEnum>();
    await Promise.all(enumRefs(contract.sourceDocument).map(async (number) => {
      const document: unknown = JSON.parse(await input.catalog.readText([shared.corpus.enum_directory, String(number), shared.corpus.enum_document].join(shared.paths.separator), input.limits.enum_max_bytes));
      const loaded = readCorpusEnum(document, number);
      if (loaded === undefined) throw new OperationExecutorError(codes.enum_invalid);
      enums.set(number, { id: number, type: loaded.type, values: acceptedValues(loaded), closed: loaded.closed, choices: enumChoices(loaded) });
    }));
    return Object.freeze({ entry, contract, enums, provider: policy, ...(longRunning ? { longRunning } : {}) });
  }
  return Object.freeze({ load, providerForPlane });
}
