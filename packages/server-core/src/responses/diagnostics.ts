import type { ProjectionDiagnostic, ProjectionRefusalCode, ProjectionResult } from "./types.js";
import { responsesConfig } from "./config.js";
import { ContractViolation } from "./errors.js";
import { deepFreeze } from "./json.js";
import { LOCATIONS } from "../shared/addresses.js";

const { diagnostics } = responsesConfig;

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
