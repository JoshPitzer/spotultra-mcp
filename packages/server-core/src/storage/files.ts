import { storageConfig } from "./config.js";

const { files } = storageConfig;

export function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.missing_error;
}

export function exists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.exists_error;
}
