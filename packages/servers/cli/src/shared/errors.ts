import { ApiOperationsError, interleave, type JsonObject } from "@spotultra/server-core";
import { sharedConfig } from "./config.js";

export const errors = sharedConfig.errors;

export type StepError = {
  readonly code: string;
  readonly message: string;
  readonly details?: JsonObject;
};

export interface ErrorDefinition {
  readonly code: string;
  readonly message: string | readonly string[];
}

export function stepError(error: ErrorDefinition, ...values: readonly string[]): StepError {
  return { code: error.code, message: typeof error.message === "string" ? error.message : interleave(error.message, values) };
}

export function refuse(error: ErrorDefinition, ...values: readonly string[]): never {
  const known = stepError(error, ...values);
  throw new ApiOperationsError(known.code, known.message);
}
