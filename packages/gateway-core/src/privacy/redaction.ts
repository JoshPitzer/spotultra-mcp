import { canonicalJson, parsed } from "../contracts/json.js";
import type { JsonValue } from "../contracts/types.js";
import { privacyConfig } from "./config.js";

const settings = privacyConfig.redaction;
const { words, fragments } = settings;
const placeholder = new RegExp(settings.placeholder.source, settings.placeholder.flags);
const segments = new RegExp(settings.name_segments.source, settings.name_segments.flags);
const separators = new RegExp(settings.name_separators.source, settings.name_separators.flags);
const descriptors = new Set(settings.descriptor_segments);
const pairNames = new Set(settings.pairs.names);
const ordinaryValue = new RegExp(settings.ordinary_value.source, settings.ordinary_value.flags);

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

function credentialName(name: string): boolean {
  return !described(name) && named(name, words.contains_always, words.exact_always);
}

function pairOfCredential(value: Readonly<Record<string, JsonValue>>): boolean {
  return Object.entries(value).some(([name, member]) => pairNames.has(name) && typeof member === "string" && credentialName(member));
}

function memberValue(name: string, member: JsonValue, inside: boolean): JsonValue {
  if (described(name)) return redactedIn(member, false);
  if (inside || credentialName(name)) return redactedIn(member, true);
  if (named(name, words.contains_shaped, words.exact_shaped) && typeof member === "string" && secretShape.test(member)) return settings.redacted;
  return redactedIn(member, false);
}

function redactedIn(value: JsonValue, inside: boolean): JsonValue {
  if (typeof value === "string") return inside ? settings.redacted : redactedText(value);
  if (typeof value === "number") return inside ? settings.redacted : value;
  if (Array.isArray(value)) return value.map((member) => redactedIn(member, inside));
  if (value !== null && typeof value === "object") {
    const pair = pairOfCredential(value);
    return Object.fromEntries(Object.entries(value).map(([name, member]) => [name, pair && name === settings.pairs.value ? settings.redacted : memberValue(name, member, inside)]));
  }
  return value;
}

interface TextGroups {
  readonly kept: string;
  readonly name?: string;
  readonly value?: string;
}

function redactedText(text: string): string {
  const document = parsed(text);
  if (document !== undefined) {
    const clean = redacted(document);
    return canonicalJson(clean) === canonicalJson(document) ? text : JSON.stringify(clean);
  }
  return credentialText.reduce((current, pattern) => current.replace(pattern, (...found: unknown[]) => {
    const groups = found[found.length - 1] as TextGroups;
    const kept = groups.name !== undefined && described(groups.name) || groups.value !== undefined && ordinaryValue.test(groups.value.trim());
    return kept ? String(found[0]) : groups.kept + settings.redacted;
  }), text);
}

export function redacted(value: JsonValue): JsonValue {
  return redactedIn(value, false);
}
