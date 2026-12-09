import type { FailedRequest } from "./types.js";

export class LifecycleError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = LifecycleError.name;
  }
}

export function failureCode(error: unknown): FailedRequest {
  const code: unknown = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" ? { code } : {};
}
