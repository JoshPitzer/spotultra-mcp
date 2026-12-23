import { ApiOperationsError, interleave, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { sharedConfig } from "./config.js";

export const errors = sharedConfig.errors;

interface ErrorDefinition {
  readonly code: string;
  readonly message: string | readonly string[];
}

export class QueryError extends ApiOperationsError {
  constructor(code: string, message: string, details: JsonObject = {}, readonly beside: JsonObject = {}) {
    super(code, message, details);
  }
}

export class StatementRejected extends Error {}

export class ServiceFailure extends Error {
  constructor(readonly body: JsonValue) {
    super();
  }
}

export class ResultUnread extends Error {}

export function queryError(error: ErrorDefinition, values: readonly string[] = [], details?: JsonObject, beside?: JsonObject): QueryError {
  return new QueryError(error.code, typeof error.message === "string" ? error.message : interleave(error.message, values), details, beside);
}

export function refuse(error: ErrorDefinition, ...values: readonly string[]): never {
  throw queryError(error, values);
}
