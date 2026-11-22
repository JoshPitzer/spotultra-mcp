import type { ProjectionDiagnostic, ProjectionLimits, ProjectionRefusalCode, ProjectionResult } from "./types.js";
import { responsesConfig } from "./config.js";
import { INDEX_OPEN, LOCATIONS, MEMBER_SEPARATOR, RESPONSE_PREFIX, RESPONSE_ROOT } from "../shared/addresses.js";

const { diagnostics, projection } = responsesConfig;

export const TRUE_JSON_BYTES = projection.literal_bytes.true;

export const FALSE_JSON_BYTES = projection.literal_bytes.false;

export const NULL_JSON_BYTES = projection.literal_bytes.null;

export class ContractViolation extends Error {

  constructor(readonly path?: string, readonly declaredPath?: string) {super(diagnostics.violation_message);}
}

export class InvalidRequest extends Error {}

export class BudgetExhausted extends Error {}

export function refused(code: ProjectionRefusalCode, diagnostic?: ProjectionDiagnostic): ProjectionResult {
  const result = { outcome: "refused" as const, code } as {
    outcome: "refused";
    code: ProjectionRefusalCode;
    diagnostic?: ProjectionDiagnostic;
  };
  if (diagnostic !== undefined) {
    Object.defineProperties(result, {
      diagnostic: {
        value: deepFreeze(diagnostic),
        enumerable: false,
        writable: false,
        configurable: false,
      },
    });
  }
  return Object.freeze(result);
}

export function jsonShape(value: unknown): string {
  if (value === null) {return diagnostics.shapes.null;}
  if (Array.isArray(value)) {return diagnostics.shapes.array;}
  return typeof value;
}

export function statusDiagnostic(status?: number): ProjectionDiagnostic {
  return {
    path: LOCATIONS.response,
    constraint: diagnostics.status_undeclared.constraint,
    expected: diagnostics.status_undeclared.expected,
    actual: diagnostics.status_undeclared.actual,
    ...(status === undefined ? {} : { observed: status }),
  };
}

export function shapeDiagnostic(error: unknown, rawResponse: unknown): ProjectionDiagnostic {
  const violation = error instanceof ContractViolation ? error : undefined;
  return {
    ...(violation?.path === undefined ? {} : { path: violation.path }),
    ...(violation?.declaredPath === undefined || violation.declaredPath === violation.path ? {} : { declared_path: violation.declaredPath }),
    constraint: diagnostics.shape_mismatch.constraint,
    expected: diagnostics.shape_mismatch.expected,
    actual: violation === undefined ? jsonShape(rawResponse) : diagnostics.shape_mismatch.actual,
  };
}

export function projectAtPath<T>(path: string, value: unknown, work: () => T): T {
  try {return work();}
  catch (error) {
    if (error instanceof ContractViolation && error.path === undefined) {
      throw new ContractViolation(path);
    }
    throw error;
  }
}

export function isRawJsonArray(value: unknown): value is unknown[] {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  try {
    if (!Array.isArray(value)) {
      return false;
    }
    if (Object.getPrototypeOf(value) !== Array.prototype) {
      return false;
    }
    const length = (value as unknown[]).length;
    return Number.isInteger(length) && length >= 0;
  } catch {
    return false;
  }
}

export function ownEnumerableDataKeys(obj: object): string[] {
  let rawKeys: readonly (string | symbol)[];
  try {
    rawKeys = Reflect.ownKeys(obj);
  } catch {
    throw new InvalidRequest();
  }
  const keys: string[] = [];
  for (const key of rawKeys) {
    if (typeof key === "symbol") {
      throw new InvalidRequest();
    }
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(obj, key);
    } catch {
      throw new InvalidRequest();
    }
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      throw new InvalidRequest();
    }
    keys.push(key);
  }
  return keys;
}

export function readRequestValue(obj: object, key: string): { present: boolean; value: unknown } {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(obj, key);
  } catch {
    throw new InvalidRequest();
  }
  if (descriptor === undefined) {
    return { present: false, value: undefined };
  }
  if (!descriptor.enumerable || !("value" in descriptor)) {
    throw new InvalidRequest();
  }
  return { present: true, value: descriptor.value };
}

export function deepFreeze<T>(value: T): T {
  if (Array.isArray(value)) {
    for (const item of value as unknown[]) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  if (typeof value === "object" && value !== null) {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    return Object.freeze(value);
  }
  return value;
}

export function branchNeeded(prefix: string, selected: ReadonlySet<string>): boolean {
  for (const path of selected) {
    if (
      path === prefix ||
      path.startsWith(`${prefix}${MEMBER_SEPARATOR}`) ||
      path.startsWith(`${prefix}${INDEX_OPEN}`) ||
      prefix.startsWith(`${path}${MEMBER_SEPARATOR}`) ||
      prefix.startsWith(`${path}${INDEX_OPEN}`) ||
      (path === RESPONSE_ROOT && prefix.startsWith(RESPONSE_PREFIX))
    ) {
      return true;
    }
  }
  return false;
}

export function credentialWithheld(prefix: string, withheld: ReadonlySet<string>): boolean {
  for (const path of withheld) {
    if (
      path === prefix ||
      prefix.startsWith(`${path}${MEMBER_SEPARATOR}`) ||
      prefix.startsWith(`${path}${INDEX_OPEN}`) ||
      path.startsWith(`${prefix}${MEMBER_SEPARATOR}`) ||
      path.startsWith(`${prefix}${INDEX_OPEN}`) ||
      path === RESPONSE_ROOT
    ) {
      return true;
    }
  }
  return false;
}

export function validProjectionLimits(value: ProjectionLimits | undefined): value is ProjectionLimits {
  return value !== undefined && [
    value.defaultMaxItems, value.defaultMaxBytes, value.minMaxItems, value.maxMaxItems,
    value.minMaxBytes, value.maxMaxBytes, value.maxSelectPaths, value.maxPathBytes,
    value.workUnits, value.storedMaxItems, value.storedMaxBytes, value.storedWorkUnits,
    value.maxResponseMatchScanItems, value.maxCollectionScanContainers,
  ].every((bound) => Number.isSafeInteger(bound) && bound > 0)
    && value.minMaxItems <= value.defaultMaxItems && value.defaultMaxItems <= value.maxMaxItems
    && value.minMaxBytes <= value.defaultMaxBytes && value.defaultMaxBytes <= value.maxMaxBytes
    && value.storedMaxItems >= value.maxMaxItems && value.storedMaxBytes >= value.maxMaxBytes;
}
