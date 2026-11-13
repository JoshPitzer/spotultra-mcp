import { ApiOperationsError } from "../shared/errors.js";
import { storageConfig } from "./config.js";

const { files } = storageConfig;

export function refuse(error: { readonly code: string; readonly message: string }): never {
  throw new ApiOperationsError(error.code, error.message);
}

export function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.missing_error;
}

export function exists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.exists_error;
}
