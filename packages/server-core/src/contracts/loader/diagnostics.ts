import { shared } from "../../shared/config.js";
import type { LoadedOperationContract, OperationMethod } from "../model/types.js";
import { CLOSED_KEYS, KEYS, PATTERNS } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isPlainJsonArray, isPlainJsonObject, requireClosedKeys, utf8Bytes } from "../validation/json.js";
import type { ContractValidationContext } from "../validation/options.js";
import { loaderConfig } from "./config.js";

export function loadNotFoundDiagnostic(context: ContractValidationContext, raw: unknown, method: OperationMethod): LoadedOperationContract["notFoundDiagnostic"] {
  if (raw === undefined) return undefined;
  if (method !== shared.http.methods.get || !isPlainJsonObject(raw) || Object.keys(raw).length !== 1) fail();
  requireClosedKeys(raw, CLOSED_KEYS.diagnostics);
  const keys = KEYS as { readonly [K in keyof typeof KEYS]: K };
  const kind = Object.hasOwn(raw, keys.path_not_found) ? keys.path_not_found : keys.item_not_found;
  const rule = raw[kind];
  if (!isPlainJsonObject(rule)) fail();
  requireClosedKeys(rule, CLOSED_KEYS.not_found_diagnostic);
  const { status, error_codes } = rule;
  if (status !== loaderConfig.grammar.not_found_status ||
      !isPlainJsonArray(error_codes, context.limits.maxScalarSetItems) || !error_codes.length) fail();
  const errorCodes = error_codes.map(code => {
    if (typeof code !== "string" || utf8Bytes(code) > context.limits.maxIdentifierBytes || !PATTERNS.service_error_code.test(code)) fail();
    return code;
  });
  if (new Set(errorCodes).size !== errorCodes.length) fail();
  return Object.freeze({ kind, status, errorCodes: Object.freeze(errorCodes) });
}
