import { GatewayError } from "../contracts/errors.js";
import { assertJson, isObject } from "../contracts/json.js";
import type { GatewayLimits, GatewayRequest } from "../contracts/types.js";

const KEYS = {
  search: ["mode", "query", "server_id", "context", "offset", "limit"],
  describe: ["mode", "server_id", "tool", "context"],
  call: ["mode", "server_id", "tool", "schema_sha256", "arguments", "context"],
} as const;

function invalid(): never {
  throw new GatewayError("invalid_request", "The gateway request does not match the selected mode.");
}

export function parseRequest(value: unknown, limits: GatewayLimits): GatewayRequest {
  assertJson(value, limits.input_max_bytes, limits.json_max_depth, "request");
  if (!isObject(value)) return invalid();
  const mode = value.mode;
  if (mode !== "search" && mode !== "describe" && mode !== "call") return invalid();
  const allowed: readonly string[] = KEYS[mode];
  if (Object.keys(value).some((key) => !allowed.includes(key))) return invalid();
  for (const key of ["server_id", "tool", "schema_sha256"] as const) {
    if (Object.hasOwn(value, key) && (typeof value[key] !== "string" || value[key].length === 0)) return invalid();
  }
  if (Object.hasOwn(value, "query") && typeof value.query !== "string") return invalid();
  if (Object.hasOwn(value, "context")) {
    if (!isObject(value.context) || Object.values(value.context).some((member) => typeof member !== "string")) return invalid();
    if (!Object.hasOwn(value, "server_id")) return invalid();
  }
  if (Object.hasOwn(value, "offset") && (!Number.isSafeInteger(value.offset) || (value.offset as number) < 0)) return invalid();
  if (Object.hasOwn(value, "limit") && (!Number.isSafeInteger(value.limit) || (value.limit as number) <= 0 || (value.limit as number) > limits.max_page_size)) return invalid();
  if (mode !== "search" && (typeof value.server_id !== "string" || typeof value.tool !== "string")) return invalid();
  if (mode === "call") {
    if (typeof value.schema_sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(value.schema_sha256) || !isObject(value.arguments)) return invalid();
  }
  return structuredClone(value) as unknown as GatewayRequest;
}
