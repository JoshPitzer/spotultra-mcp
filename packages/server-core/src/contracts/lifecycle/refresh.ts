import { shared } from "../../shared/config.js";
import type { OperationMethod, Plane } from "../model/types.js";
import { CLOSED_KEYS, KEYS, PATTERNS } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isNonblankString, isPlainJsonArray, isPlainJsonObject, requireClosedKeys, utf8Bytes } from "../validation/json.js";
import type { ContractValidationContext } from "../validation/options.js";
import { lifecycleConfig } from "./config.js";

const roles = lifecycleConfig.grammar.refresh_roles;

function fields(raw: unknown, keys: ReadonlySet<string>): Record<string, unknown> {
  if (!isPlainJsonObject(raw) || Object.keys(raw).length !== keys.size) fail();
  requireClosedKeys(raw, keys);
  return raw;
}

function validateHistory(context: ContractValidationContext, raw: Record<string, unknown>): void {
  requireClosedKeys(raw, CLOSED_KEYS.refresh_history);
  const history = fields(raw.history, CLOSED_KEYS.refresh_fields);
  const states = fields(raw.history_completion, CLOSED_KEYS.refresh_completion);
  const correlation = fields(raw.correlation, CLOSED_KEYS.refresh_correlation);
  const list = (items: unknown) => isPlainJsonArray(items, context.limits.maxScalarSetItems) &&
    items.length > 0 && items.every(isNonblankString) && new Set(items).size === items.length;
  const names = [history.id, history.request_id, history.refresh_type, history.exception, states.state_path];
  if (!isNonblankString(history.collection) || !list(names) || typeof history.top !== "number" ||
      !Number.isSafeInteger(history.top) || history.top <= 1 || history.latest_top !== 1 ||
      !list(states.pending_values) || !list(states.additional_failed_values) ||
      typeof correlation.case_sensitive !== "boolean" || !isNonblankString(correlation.without_request_id) ||
      !list(correlation.plain_types) || !list(correlation.full_types) ||
      !isPlainJsonArray(raw.error_code_members, context.limits.maxScalarSetItems) ||
      !raw.error_code_members.length || !raw.error_code_members.every(list)) fail();
}

export function validateRefresh(context: ContractValidationContext, raw: unknown, plane: Plane, id: string, method: OperationMethod): void {
  if (raw === undefined) return;
  if (!isPlainJsonObject(raw) || (raw.role !== roles.model && raw.role !== roles.start && raw.role !== roles.history) ||
      method !== (raw.role === roles.start ? shared.http.methods.post : shared.http.methods.get)) fail();
  if (Object.hasOwn(raw, KEYS.from)) {
    requireClosedKeys(raw, CLOSED_KEYS.refresh_reference);
    const ref = fields(raw.from, CLOSED_KEYS.refresh_from);
    if (ref.plane !== plane || typeof ref.spotultra_id !== "string" || ref.spotultra_id === id ||
        !PATTERNS.spotultra_id.test(ref.spotultra_id) || utf8Bytes(ref.spotultra_id) > context.limits.maxIdentifierBytes) fail();
  } else if (raw.role === roles.model) {
    requireClosedKeys(raw, CLOSED_KEYS.refresh_model);
    if (!isNonblankString(raw.member) || typeof raw.value !== "boolean") fail();
  } else if (raw.role === roles.start) {
    requireClosedKeys(raw, CLOSED_KEYS.refresh_start);
    const request = fields(raw.request, CLOSED_KEYS.refresh_request);
    const full = fields(request.full, CLOSED_KEYS.refresh_full);
    const refusal = fields(raw.not_refreshable, CLOSED_KEYS.refresh_refusal);
    if (!isNonblankString(request.notify) || !isNonblankString(full.type) || !isNonblankString(full.table) ||
        typeof full.apply_policy !== "boolean" || !isNonblankString(refusal.status) ||
        !Number.isInteger(refusal.refused_status) || !Number.isInteger(raw.daily_refresh_limit_status) ||
        refusal.refused_status === raw.daily_refresh_limit_status) fail();
  } else validateHistory(context, raw);
}
