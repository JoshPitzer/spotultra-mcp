import { shared } from "../../shared/config.js";
import type { ContractSide, CredentialSensitivity } from "../model/types.js";
import { CLOSED_KEYS, KEYS } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isPlainJsonObject, optionalString, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";

export function loadSensitivity(
  obj: object,
  side: ContractSide,
  type: string,
  inheritedAlways: boolean,
): CredentialSensitivity | undefined {
  const raw = readOwnDataValue(obj, KEYS.sensitivity);
  if (!raw.present) {
    return undefined;
  }
  if (!isPlainJsonObject(raw.value)) {
    fail();
  }
  requireClosedKeys(raw.value, CLOSED_KEYS.sensitivity);
  if (requireString(raw.value, KEYS.kind) !== "credential") {
    fail();
  }
  const when = requireString(raw.value, KEYS.when);
  if (when !== "always" && when !== "uri_has_userinfo_or_query") {
    fail();
  }
  if (
    when === "uri_has_userinfo_or_query" &&
    (side !== "request" || type !== "string" || optionalString(obj, KEYS.format) !== shared.formats.names.uri || inheritedAlways)
  ) {
    fail();
  }
  if (side === "response" && when !== "always") {
    fail();
  }
  return Object.freeze({ kind: "credential" as const, when });
}
