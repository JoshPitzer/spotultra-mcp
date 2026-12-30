import type { JsonObject } from "./json.js";

export class ApiOperationsError extends Error {
  constructor(readonly code: string, message: string, readonly details?: JsonObject) {
    super(message);
    this.name = new.target.name;
  }
}

export function refuse(error: { readonly code: string; readonly message: string }): never {
  throw new ApiOperationsError(error.code, error.message);
}
