import { contractsConfig } from "../config.js";
import type { OperationContractErrorCode } from "../model/types.js";

export type { OperationContractErrorCode } from "../model/types.js";

export const OPERATION_CONTRACT_ERROR_MESSAGES: Readonly<Record<OperationContractErrorCode, string>> = contractsConfig.codes.messages;

export type OperationContractCheck = keyof typeof contractsConfig.codes.checks;

export const CHECKS = Object.fromEntries(Object.keys(contractsConfig.codes.checks).map((check) => [check, check])) as { readonly [K in OperationContractCheck]: K };

export class OperationContractError extends Error {
  readonly code: OperationContractErrorCode;
  readonly reason: string;
  readonly path: string | undefined;

  constructor(code: OperationContractErrorCode, check?: OperationContractCheck, path?: string) {
    super(OPERATION_CONTRACT_ERROR_MESSAGES[code]);
    this.name = contractsConfig.codes.error_name;
    this.code = code;
    this.reason = check === undefined ? this.message : contractsConfig.codes.checks[check];
    this.path = path;
  }
}

export function fail(check?: OperationContractCheck, path?: string): never {
  throw new OperationContractError("invalid_contract", check, path);
}

export function failUnsupported(): never {
  throw new OperationContractError("unsupported_schema");
}
