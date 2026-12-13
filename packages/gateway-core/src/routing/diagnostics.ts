import { GatewayError } from "../contracts/errors.js";
import { isObject, jsonObject } from "../contracts/json.js";
import type { CallReply, DiagnosticStore, GatewayLimits, JsonObject, JsonValue } from "../contracts/types.js";
import { redacted } from "../privacy/redaction.js";
import { routingConfig } from "./config.js";
import { textBlock } from "./result.js";

const { members, messages } = routingConfig.diagnostics;
const { json_kind: kind, text_content_type: textType } = routingConfig.gateway;

function fits(value: JsonObject, limits: GatewayLimits): boolean {
  try {
    jsonObject(value, limits.diagnostic_inline_bytes, limits.json_max_depth, kind);
    return true;
  } catch (error) {
    if (error instanceof GatewayError) return false;
    throw error;
  }
}

async function saved(full: JsonObject, store: DiagnosticStore): Promise<JsonObject> {
  const file = await store.save(full).catch(() => undefined);
  return { [members.truncated]: true, ...(file === undefined ? { [members.next_step]: messages.unsaved } : { [members.file]: file, [members.next_step]: messages.saved }) };
}

function shortened(details: JsonObject, limits: GatewayLimits): JsonObject {
  return Object.fromEntries(Object.entries(details).flatMap(([name, member]): [string, JsonValue][] => {
    if (typeof member === "string") return [[name, member.slice(0, limits.summary_chars)]];
    return member !== null && typeof member === "object" ? [] : [[name, member]];
  }));
}

export async function diagnosticError(error: GatewayError, limits: GatewayLimits, store: DiagnosticStore): Promise<GatewayError> {
  if (error.details === undefined) return error;
  const details = redacted(error.details) as JsonObject;
  const full: JsonObject = { code: error.code, message: error.message, details };
  if (fits(full, limits)) return new GatewayError(error.code, error.message, details);
  return new GatewayError(error.code, error.message, { ...shortened(details, limits), ...await saved(full, store) });
}

function excerpt(content: readonly JsonValue[], limits: GatewayLimits): JsonValue[] {
  return content.flatMap((item) => isObject(item) && item.type === textType && typeof item.text === "string" ? [textBlock(item.text.slice(0, limits.summary_chars))] : []);
}

export async function diagnosticReply(reply: CallReply, limits: GatewayLimits, store: DiagnosticStore): Promise<CallReply> {
  const full: CallReply = { isError: reply.isError, content: redacted(reply.content) as JsonValue[] };
  if (fits(full, limits)) return full;
  return { isError: full.isError, content: [...excerpt(full.content, limits), textBlock(JSON.stringify(await saved(full, store)))] };
}
