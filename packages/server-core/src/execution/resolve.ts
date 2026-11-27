import { contractsConfig } from "../contracts/config.js";
import { loadOperationContractJson, OperationContractError, SCALAR_TYPES, type LoadedOperationContract } from "../contracts/index.js";
import type { OperationExecutorInput, OperationEntry, ProviderPolicy, RequestEnum } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";
import { digestHex } from "../shared/digest.js";
import { object, OperationExecutorError } from "./errors.js";

const codes = executionConfig.codes;
const operationId = pattern(executionConfig.addresses.operation_id);
const enumMembers = shared.corpus.enum_members;

export interface ResolvedOperation {
  readonly entry: OperationEntry;
  readonly contract: LoadedOperationContract;
  readonly enums: ReadonlyMap<number, RequestEnum>;
  readonly provider: ProviderPolicy;
}

export function executionLane(operation: ResolvedOperation): "delegated" | "application" {
  return operation.contract.executionIdentity === contractsConfig.grammar.execution_identities.application_only ? "application" : "delegated";
}

export interface OperationResolver {
  load(provider: string, id: string): Promise<ResolvedOperation>;
  providerForPlane(plane: string): string;
}

function refusal(contract: string, error: unknown): Readonly<Record<string, unknown>> {
  if (!(error instanceof OperationContractError)) return { contract };
  return { contract, reason: error.reason, ...(error.path === undefined ? {} : { path: error.path }) };
}

export function createOperationResolver(input: OperationExecutorInput): OperationResolver {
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
    const url = new URL(shared.http.origin_prefix + contract.host + contract.path);
    if (!policy.origins.includes(url.origin)) throw new OperationExecutorError(codes.endpoint_refused);
    const enumIds = new Set<number>();
    function collect(value: unknown): void {
      if (Array.isArray(value)) { for (const item of value) collect(item); return; }
      if (!object(value)) return;
      const reference = value[contractsConfig.keys.enum_ref];
      if (typeof reference === "number") enumIds.add(reference);
      for (const item of Object.values(value)) collect(item);
    }
    collect(contract.sourceDocument);
    const enums = new Map<number, RequestEnum>();
    await Promise.all([...enumIds].map(async (number) => {
      const document: unknown = JSON.parse(await input.catalog.readText([shared.corpus.enum_directory, String(number), shared.corpus.enum_document].join(shared.paths.separator), input.limits.enum_max_bytes));
      const closed = object(document) ? document[enumMembers.closed] : undefined;
      const values = object(document) ? document[enumMembers.values] : undefined;
      if (!object(document) || document[enumMembers.id] !== number || !SCALAR_TYPES.has(String(document[enumMembers.type])) || typeof closed !== "boolean" || !Array.isArray(values) || values.some((value) => value !== null && !["string", "number", "boolean"].includes(typeof value))) throw new OperationExecutorError(codes.enum_invalid);
      enums.set(number, { id: number, type: String(document[enumMembers.type]), values: values as RequestEnum["values"], closed });
    }));
    return Object.freeze({ entry, contract, enums, provider: policy });
  }
  return Object.freeze({ load, providerForPlane });
}
