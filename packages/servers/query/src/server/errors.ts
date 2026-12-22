import { ApiOperationsError, type JsonObject } from "@spotultra/server-core";
import { errors, QueryError } from "../shared/errors.js";

export function errorReply(error: unknown): JsonObject {
  if (!(error instanceof ApiOperationsError)) return { error: { code: errors.unavailable.code, message: errors.unavailable.message } };
  return { error: { code: error.code, message: error.message, ...error.details }, ...(error instanceof QueryError ? error.beside : {}) };
}
