import { authenticationConfig } from "./config.js";

const { files } = authenticationConfig;

export function absent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.missing_error;
}
