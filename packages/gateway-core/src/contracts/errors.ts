import type { JsonObject } from "./types.js";

export class GatewayError extends Error {
  readonly code: string;
  readonly details: JsonObject | undefined;

  constructor(code: string, message: string, details?: JsonObject) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
    this.details = details;
  }
}

export function assertActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new GatewayError("request_cancelled", "The gateway request was cancelled.");
  }
}
