import { GatewayError } from "../contracts/errors.js";
import { canonicalJson, jsonObject, parsed } from "../contracts/json.js";
import type { DiagnosticStore, GatewayLimits, JsonObject, JsonValue } from "../contracts/types.js";
import { routingConfig } from "./config.js";

const settings = routingConfig.diagnostics;
const { members, messages } = settings;
const kind = routingConfig.gateway.json_kind;
const credentialNames = new Set(settings.credential_names);
const shapedNames = new Set(settings.shaped_credential_names);
const secretShape = new RegExp(settings.secret_shape.source, settings.secret_shape.flags);
const separators = new RegExp(settings.name_separators.source, settings.name_separators.flags);
const credentialText = settings.credential_text.map((entry) => new RegExp(entry.source.replaceAll(settings.names_placeholder, settings.text_names), entry.flags));

function credentialMember(name: string, member: JsonValue): boolean {
  const normalized = name.toLowerCase().replace(separators, "");
  return credentialNames.has(normalized) || shapedNames.has(normalized) && typeof member === "string" && secretShape.test(member);
}

function redactedText(text: string): string {
  const document = parsed(text);
  if (document !== undefined) {
    const clean = redacted(document);
    return canonicalJson(clean) === canonicalJson(document) ? text : JSON.stringify(clean);
  }
  return credentialText.reduce((current, pattern) => current.replace(pattern, (_match, kept: string) => kept + settings.redacted), text);
}

export function redacted(value: JsonValue): JsonValue {
  if (typeof value === "string") return redactedText(value);
  if (Array.isArray(value)) return value.map(redacted);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, member]) => [name, credentialMember(name, member) ? settings.redacted : redacted(member)]));
  }
  return value;
}

function fits(value: JsonObject, limits: GatewayLimits): boolean {
  try {
    jsonObject(value, limits.output_max_bytes, limits.json_max_depth, kind);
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

export async function diagnosticReply(reply: JsonObject, limits: GatewayLimits, store: DiagnosticStore): Promise<JsonObject> {
  const full = redacted(reply) as JsonObject;
  if (fits(full, limits)) return full;
  return { ...full, result: settings.error_result, ...await saved(full, store) };
}
