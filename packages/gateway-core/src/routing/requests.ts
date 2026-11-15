import { GatewayError } from "../contracts/errors.js";
import { assertJson, isObject } from "../contracts/json.js";
import type { GatewayLimits, GatewayRequest } from "../contracts/types.js";

const KEYS = {
  search: ["mode", "query", "server_id", "context", "offset", "limit"],
  describe: ["mode", "server_id", "tool", "context"],
  call: ["mode", "server_id", "tool", "schema_sha256", "arguments", "context"],
} as const;

const MODES = Object.keys(KEYS);

function invalid(problem: string, field?: string, mode?: keyof typeof KEYS): never {
  throw new GatewayError("invalid_request", `The gateway request does not match the selected mode: ${problem}`, {
    ...(field === undefined ? {} : { field }),
    ...(mode === undefined ? { modes: MODES } : { mode, accepted_fields: [...KEYS[mode]] }),
  });
}

export function parseRequest(value: unknown, limits: GatewayLimits): GatewayRequest {
  assertJson(value, limits.input_max_bytes, limits.json_max_depth, "request");
  if (!isObject(value)) return invalid("the request must be an object.");
  const mode = value.mode;
  if (mode !== "search" && mode !== "describe" && mode !== "call") return invalid(`mode must be one of ${MODES.join(", ")}.`, "mode");
  const allowed: readonly string[] = KEYS[mode];
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) return invalid(`${unknown} is not accepted in ${mode} mode. Accepted fields: ${allowed.join(", ")}.`, unknown, mode);
  for (const key of ["server_id", "tool", "schema_sha256"] as const) {
    if (Object.hasOwn(value, key) && (typeof value[key] !== "string" || value[key].length === 0)) return invalid(`${key} must be a non-empty string.`, key, mode);
  }
  if (Object.hasOwn(value, "query") && typeof value.query !== "string") return invalid("query must be a string.", "query", mode);
  if (Object.hasOwn(value, "context")) {
    if (!isObject(value.context) || Object.values(value.context).some((member) => typeof member !== "string")) return invalid("context must be an object whose values are strings.", "context", mode);
    if (!Object.hasOwn(value, "server_id")) return invalid("context needs server_id.", "server_id", mode);
  }
  if (Object.hasOwn(value, "offset") && (!Number.isSafeInteger(value.offset) || (value.offset as number) < 0)) return invalid("offset must be an integer of 0 or more.", "offset", mode);
  if (Object.hasOwn(value, "limit") && (!Number.isSafeInteger(value.limit) || (value.limit as number) <= 0 || (value.limit as number) > limits.max_page_size)) return invalid(`limit must be an integer from 1 to ${limits.max_page_size}.`, "limit", mode);
  if (mode !== "search") {
    for (const key of ["server_id", "tool"] as const) {
      if (typeof value[key] !== "string") return invalid(`${mode} mode requires ${key}.`, key, mode);
    }
  }
  if (mode === "call") {
    if (typeof value.schema_sha256 !== "string") return invalid("call mode requires schema_sha256; describe the tool first and pass the schema_sha256 it returns.", "schema_sha256", mode);
    if (!/^[0-9a-f]{64}$/u.test(value.schema_sha256)) return invalid("schema_sha256 must be the 64-character lowercase hexadecimal digest returned by describe.", "schema_sha256", mode);
    if (!isObject(value.arguments)) return invalid("call mode requires arguments as an object; pass {} when the tool takes none.", "arguments", mode);
  }
  return structuredClone(value) as unknown as GatewayRequest;
}
