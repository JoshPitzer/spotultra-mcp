import { contractsConfig } from "../config.js";
import type { OperationContractErrorCode } from "../model/types.js";

export type { OperationContractErrorCode } from "../model/types.js";

export const OPERATION_CONTRACT_ERROR_MESSAGES: Readonly<Record<OperationContractErrorCode, string>> = contractsConfig.codes.messages;

export class OperationContractError extends Error {
  readonly code: OperationContractErrorCode;

  constructor(code: OperationContractErrorCode) {
    super(OPERATION_CONTRACT_ERROR_MESSAGES[code]);
    this.name = contractsConfig.codes.error_name;
    this.code = code;
  }
}

export function fail(): never {
  throw new OperationContractError("invalid_contract");
}

export function failUnsupported(): never {
  throw new OperationContractError("unsupported_schema");
}
