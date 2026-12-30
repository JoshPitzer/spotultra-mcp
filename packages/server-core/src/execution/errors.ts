import { isJsonScalar } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { isObject } from "../shared/json.js";
import { executionConfig } from "./config.js";

const codes = executionConfig.codes;

export class OperationExecutorError extends Error {
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: string, details: Readonly<Record<string, unknown>> = {}) {
    super(code);
    this.name = OperationExecutorError.name;
    this.code = code;
    this.details = details;
  }
}

export function object(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  return Reflect.ownKeys(value).every((key) => typeof key === "string" && Object.getOwnPropertyDescriptor(value, key)?.get === undefined && Object.getOwnPropertyDescriptor(value, key)?.set === undefined);
}

export function active(signal?: AbortSignal): void {
  if (signal?.aborted) throw new OperationExecutorError(codes.operation_cancelled);
}

export function fileChanged(): never {
  throw new OperationExecutorError(shared.codes.file_changed, { message: executionConfig.files.messages.changed });
}

export function finiteJson(value: unknown, maxDepth: number): string {
  const seen = new Set<object>();
  function inspect(member: unknown, depth: number): void {
    if (depth > maxDepth) throw new OperationExecutorError(codes.json_too_deep);
    if (isJsonScalar(member)) return;
    if (typeof member !== "object" || member === null || seen.has(member) || !(Array.isArray(member) || object(member))) throw new OperationExecutorError(codes.json_invalid);
    seen.add(member);
    for (const item of Object.values(member)) inspect(item, depth + 1);
    seen.delete(member);
  }
  inspect(value, 0);
  return JSON.stringify(value);
}
