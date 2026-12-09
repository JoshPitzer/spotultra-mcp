import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { presentationConfig } from "./config.js";

const { errors } = presentationConfig;

export function errorResult(error: unknown): JsonObject {
  if (error instanceof GatewayError) {
    return { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } };
  }
  return { error: { code: errors.unavailable.code, message: errors.unavailable.message } };
}
