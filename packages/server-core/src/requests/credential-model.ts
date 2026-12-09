import type { LoadedOperationContract } from "../contracts/index.js";

export interface ResolvedCredential {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly binding: string;
}

export function credentialModel(contract: LoadedOperationContract) {
  return {
    unsupported: contract.unsupportedCredentialInputs ?? [],
    conditional: contract.conditionalCredentialInputPaths ?? [],
  };
}
