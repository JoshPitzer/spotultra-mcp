import { ApiOperationsError } from "../shared/errors.js";
import type { JsonObject } from "../shared/json.js";
import { serverConfig } from "./config.js";

export function apiOperationsErrorResult(error: unknown): JsonObject {
  const known = error instanceof ApiOperationsError ? error : serverConfig.errors.unavailable;
  return { error: { code: known.code, message: known.message } };
}
