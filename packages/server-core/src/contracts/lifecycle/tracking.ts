import { shared } from "../../shared/config.js";
import { requireSafeControlPath } from "../controls/paths.js";
import type { LifecycleTracking, OperationMethod, Plane, ResponseVariant } from "../model/types.js";
import { CLOSED_KEYS, KEYS, PATTERNS, TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isNonblankString, isPlainJsonArray, isPlainJsonObject, isSuccessStatus, requireClosedKeys, utf8Bytes } from "../validation/json.js";
import { lifecyclePlanePermitted, type ContractValidationContext } from "../validation/options.js";
import { lifecycleConfig } from "./config.js";

const kinds = lifecycleConfig.grammar.lifecycle_kinds;

function states(context: ContractValidationContext, raw: unknown): readonly string[] {
  if (!isPlainJsonArray(raw, context.limits.maxScalarSetItems) || !raw.length || !raw.every(isNonblankString)) fail();
  return raw;
}

function validateStatus(context: ContractValidationContext, raw: Record<string, unknown>, variants: readonly ResponseVariant[]): void {
  requireClosedKeys(raw, CLOSED_KEYS.lifecycle_tracking_status);
  const header = raw.operation_id_header;
  if (typeof header !== "string" || !PATTERNS.control_header_name.test(header) || utf8Bytes(header) > context.limits.maxHeaderNameBytes) fail();
  const path = requireSafeControlPath(context, raw.state_path);
  for (const variant of variants) {
    const member = variant.root?.members?.find(candidate => candidate.name === path);
    if (!member?.alwaysPresent || member.type !== TYPES.string || member.enum_ref === undefined) fail();
  }
  const all = [...states(context, raw.pending_values), ...states(context, raw.succeeded_values), ...states(context, raw.failed_values)];
  if (new Set(all).size !== all.length) fail();
}

function validateResult(context: ContractValidationContext, raw: Record<string, unknown>, variants: readonly ResponseVariant[]): void {
  requireClosedKeys(raw, CLOSED_KEYS.lifecycle_tracking_result);
  const aliases = raw.result_status_aliases;
  if (!isPlainJsonObject(aliases)) fail();
  const statuses = new Set(variants.map(variant => variant.status));
  for (const [source, target] of Object.entries(aliases)) {
    if (!variants.some(variant => String(variant.status) === source) || !isSuccessStatus(target) || target === Number(source)) fail();
    statuses.add(target);
  }
  const transient = raw.transient_result_statuses;
  if (!isPlainJsonArray(transient, context.limits.maxScalarSetItems) || new Set(transient).size !== transient.length ||
      !transient.every(code => typeof code === "number" && Number.isInteger(code) && code >= shared.http.success_status.minimum &&
        code <= shared.http.error_status.maximum && !statuses.has(code))) fail();
}

export function loadLifecycleTracking(context: ContractValidationContext, raw: unknown, plane: Plane, method: OperationMethod,
  variants: readonly ResponseVariant[]): LifecycleTracking | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainJsonObject(raw) || raw.kind !== kinds.fabric_core_lro || !lifecyclePlanePermitted(context, kinds.fabric_core_lro, plane) ||
      method !== shared.http.methods.get || !variants.length || !variants.every(variant => variant.lifecycle.kind === kinds.terminal)) fail();
  if (raw.role === KEYS.status) validateStatus(context, raw, variants);
  else if (raw.role === KEYS.result) validateResult(context, raw, variants);
  else fail();
  return raw as LifecycleTracking;
}
