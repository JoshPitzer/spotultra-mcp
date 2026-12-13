import { contractsConfig } from "../contracts/config.js";
import { GatewayError } from "../contracts/errors.js";
import { jsonObject } from "../contracts/json.js";
import type { CallReply, DiagnosticStore, GatewayLimits, JsonObject, JsonValue } from "../contracts/types.js";
import { redacted } from "../privacy/redaction.js";
import { routingConfig } from "./config.js";
import { textBlock, textOf } from "./result.js";

const { members, messages } = routingConfig.diagnostics;
const results = contractsConfig.replies.result_members;
const kind = routingConfig.gateway.json_kind;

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
  let left = limits.summary_chars;
  return content.flatMap((item) => {
    const text = textOf(item);
    if (text === undefined || text.length === 0 || left === 0) return [];
    const kept = text.slice(0, left);
    left -= kept.length;
    return [textBlock(kept)];
  });
}

interface DiagnosticOrigin {
  readonly server: string;
  readonly tool: string;
}

export async function diagnosticReply(reply: CallReply, origin: DiagnosticOrigin, limits: GatewayLimits, store: DiagnosticStore): Promise<CallReply> {
  const full: CallReply = { isError: reply.isError, content: redacted(reply.content) as JsonValue[] };
  if (fits(full, limits)) return full;
  const file: JsonObject = { [members.server]: origin.server, [members.tool]: origin.tool, [results.is_error]: full.isError, [results.content]: full.content };
  return { isError: full.isError, content: [...excerpt(full.content, limits), textBlock(JSON.stringify(await saved(file, store)))] };
}
