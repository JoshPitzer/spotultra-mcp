import { AsyncLocalStorage } from "node:async_hooks";
import { OperationContractError } from "./errors.js";

export interface ContractLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxArrayLength: number;
  readonly maxInlineDecodedBytes: number;
  readonly maxCredentialDecodedBytes: number;
  readonly maxPrivateArtifactBytes: number;
  readonly maxPrivateFileNames: number;
  readonly maxPrivateMediaTypes: number;
  readonly maxPrivateMediaTypeLength: number;
  readonly maxPrivateFilenameLength: number;
  readonly maxPrivateExtensionLength: number;
  readonly maxPathBytes: number;
  readonly maxNameBytes: number;
  readonly maxIdentifierBytes: number;
  readonly maxOperationNameBytes: number;
  readonly maxAliases: number;
  readonly maxControlPathBytes: number;
  readonly maxBindings: number;
  readonly maxScalarSetItems: number;
  readonly maxReconciliationReads: number;
  readonly maxDiscriminators: number;
  readonly maxDiscriminatorBranches: number;
  readonly maxBranchMembers: number;
  readonly maxRequiredWrappers: number;
  readonly maxNullableContainers: number;
  readonly maxVariants: number;
  readonly maxHeaderNameBytes: number;
  readonly maxSourceDepth: number;
  readonly maxSourceNodes: number;
}

export interface ContractLoaderOptions {
  readonly limits: ContractLimits;
  readonly lifecyclePlanes?: Readonly<Record<string, readonly string[]>>;
}

const context = new AsyncLocalStorage<ContractLoaderOptions>();

export function bounds(): ContractLimits {
  const limits = activeContractLimits();
  if (limits === undefined) throw new OperationContractError("invalid_contract");
  return limits;
}

export function activeContractLimits(): ContractLimits | undefined {
  return context.getStore()?.limits;
}

export function lifecyclePlanePermitted(kind: string, plane: string): boolean {
  const planes = context.getStore()?.lifecyclePlanes?.[kind];
  return planes === undefined || planes.includes(plane);
}

export function withContractOptions<T>(options: ContractLoaderOptions, load: () => T): T {
  if (!options || !options.limits || Object.values(options.limits).some((limit) => !Number.isSafeInteger(limit) || limit < 1)) {
    throw new OperationContractError("invalid_contract");
  }
  const limits = Object.freeze({ ...options.limits });
  const lifecyclePlanes = options.lifecyclePlanes === undefined ? undefined : Object.freeze(Object.fromEntries(
    Object.entries(options.lifecyclePlanes).map(([kind, planes]) => [kind, Object.freeze([...planes])]),
  ));
  return context.run(Object.freeze({ limits, ...(lifecyclePlanes === undefined ? {} : { lifecyclePlanes }) }), load);
}
