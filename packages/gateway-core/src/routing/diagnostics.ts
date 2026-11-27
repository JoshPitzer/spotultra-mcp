import { GatewayError } from "../contracts/errors.js";
import { canonicalJson, jsonObject, parsed } from "../contracts/json.js";
import type { DiagnosticStore, GatewayLimits, JsonObject, JsonValue } from "../contracts/types.js";
import { routingConfig } from "./config.js";

const settings = routingConfig.diagnostics;
const { members, messages, words, fragments } = settings;
const kind = routingConfig.gateway.json_kind;
const placeholder = new RegExp(settings.placeholder.source, settings.placeholder.flags);
const segments = new RegExp(settings.name_segments.source, settings.name_segments.flags);
const separators = new RegExp(settings.name_separators.source, settings.name_separators.flags);
const descriptors = new Set(settings.descriptor_segments);

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(placeholder, (match, key: string) => values[key] ?? match);
}

function alternation(list: readonly string[]): string {
  return list.map((word) => [...word].map((letter) => fill(fragments.letter, { lower: letter.toLowerCase(), upper: letter.toUpperCase() })).join(fragments.word_separator)).join(fragments.alternation);
}

function identifier(contains: readonly string[], exact: readonly string[]): string {
  return fill(fragments.identifier, { name_char: fragments.name_char, contains: alternation(contains), exact: alternation(exact) });
}

function word(list: readonly string[]): string {
  return fill(fragments.word, { name_char: fragments.name_char, words: alternation(list) });
}

const textValues = {
  always: identifier(words.contains_always, words.exact_always),
  shaped: identifier(words.contains_shaped, words.exact_shaped),
  headers: word(words.headers),
  cookies: word(words.cookies),
  schemes: alternation(words.schemes),
  presented: word(words.presented),
  shape: fragments.shape,
  doubtful: fragments.doubtful,
};
const credentialText = settings.credential_text.map((entry) => new RegExp(fill(entry.source, textValues), entry.flags));
const secretShape = new RegExp(fill(fragments.anchored.source, { body: fragments.shape }), fragments.anchored.flags);

function described(name: string): boolean {
  const last = name.split(segments).filter((part) => part.length > 0).pop();
  return last !== undefined && descriptors.has(last.toLowerCase());
}

function named(name: string, contains: readonly string[], exact: readonly string[]): boolean {
  const normalized = name.toLowerCase().replace(separators, "");
  return exact.includes(normalized) || contains.some((entry) => normalized.includes(entry));
}

function credentialMember(name: string, member: JsonValue): boolean {
  if (described(name)) return false;
  return named(name, words.contains_always, words.exact_always) || named(name, words.contains_shaped, words.exact_shaped) && typeof member === "string" && secretShape.test(member);
}

interface TextGroups {
  readonly kept: string;
  readonly name?: string;
}

function redactedText(text: string): string {
  const document = parsed(text);
  if (document !== undefined) {
    const clean = redacted(document);
    return canonicalJson(clean) === canonicalJson(document) ? text : JSON.stringify(clean);
  }
  return credentialText.reduce((current, pattern) => current.replace(pattern, (...found: unknown[]) => {
    const groups = found[found.length - 1] as TextGroups;
    return groups.name !== undefined && described(groups.name) ? String(found[0]) : groups.kept + settings.redacted;
  }), text);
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
