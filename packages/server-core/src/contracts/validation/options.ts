import { OperationContractError } from "./errors.js";

export interface ContractLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxArrayLength: number;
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
  readonly maxMemberGroups: number;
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

export type ContractValidationContext = ContractLoaderOptions;

export function lifecyclePlanePermitted(context: ContractValidationContext, kind: string, plane: string): boolean {
  const planes = context.lifecyclePlanes?.[kind];
  return planes === undefined || planes.includes(plane);
}

export function createContractValidationContext(options: ContractLoaderOptions): ContractValidationContext {
  if (!options || !options.limits || Object.values(options.limits).some((limit) => !Number.isSafeInteger(limit) || limit < 1)) {
    throw new OperationContractError("invalid_contract");
  }
  const limits = Object.freeze({ ...options.limits });
  const lifecyclePlanes = options.lifecyclePlanes === undefined ? undefined : Object.freeze(Object.fromEntries(
    Object.entries(options.lifecyclePlanes).map(([kind, planes]) => [kind, Object.freeze([...planes])]),
  ));
  return Object.freeze({ limits, ...(lifecyclePlanes === undefined ? {} : { lifecyclePlanes }) });
}
