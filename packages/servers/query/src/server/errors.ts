import { ApiOperationsError, type JsonObject } from "@spotultra/server-core";
import { errors, QueryError } from "../shared/errors.js";
import { serverConfig } from "./config.js";

const { reply } = serverConfig.result;

export function errorReply(error: unknown): JsonObject {
  if (!(error instanceof ApiOperationsError)) return { [reply.error]: { [reply.code]: errors.unavailable.code, [reply.message]: errors.unavailable.message } };
  return { [reply.error]: { [reply.code]: error.code, [reply.message]: error.message, ...error.details }, ...(error instanceof QueryError ? error.beside : {}) };
}
