import { shared } from "../../shared/config.js";
import { requireSafeControlPath } from "../controls/paths.js";
import type { OperationMethod, Plane, ResponseVariant } from "../model/types.js";
import { CLOSED_KEYS, PATTERNS, TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isNonblankString, isPlainJsonObject, requireClosedKeys } from "../validation/json.js";
import type { ContractValidationContext } from "../validation/options.js";

export function validateWorkspace(context: ContractValidationContext, raw: unknown, method: OperationMethod, variants: readonly ResponseVariant[]): void {
  if (raw === undefined) return;
  if (method !== shared.http.methods.get || !isPlainJsonObject(raw) || !isPlainJsonObject(raw.personal)) fail();
  requireClosedKeys(raw, CLOSED_KEYS.workspace);
  requireClosedKeys(raw.personal, CLOSED_KEYS.workspace_personal);
  const name = requireSafeControlPath(context, raw.personal.member);
  if (!isNonblankString(raw.personal.value) || !variants.length) fail();
  for (const variant of variants) {
    const member = variant.root?.members?.find(item => item.name === name);
    if (member?.type !== TYPES.string || member.enum_ref === undefined || member.sensitivity) fail();
  }
}

export function validateShortcut(raw: unknown, plane: Plane, id: string, method: OperationMethod): void {
  if (raw === undefined) return;
  if (method !== shared.http.methods.post || !isPlainJsonObject(raw) || !isPlainJsonObject(raw.read)) fail();
  requireClosedKeys(raw, CLOSED_KEYS.shortcut);
  requireClosedKeys(raw.read, CLOSED_KEYS.shortcut_read);
  if (!isNonblankString(raw.conflict_policy) || raw.read.plane !== plane || raw.read.spotultra_id === id ||
      typeof raw.read.spotultra_id !== "string" || !PATTERNS.spotultra_id.test(raw.read.spotultra_id)) fail();
}
