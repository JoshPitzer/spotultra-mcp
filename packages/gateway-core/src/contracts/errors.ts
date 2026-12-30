import { contractsConfig } from "./config.js";
import type { JsonObject } from "./types.js";

const { errors } = contractsConfig;

export class GatewayError extends Error {
  readonly code: string;
  readonly details: JsonObject | undefined;

  constructor(code: string, message: string, details?: JsonObject) {
    super(message);
    this.name = errors.name;
    this.code = code;
    this.details = details;
  }
}

export function refusal(error: { readonly code: string; readonly message: string }): GatewayError {
  return new GatewayError(error.code, error.message);
}

export function assertActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new GatewayError(errors.codes.request_cancelled, errors.messages.request_cancelled);
  }
}
