import type { Ajv, ErrorObject, Format } from "ajv";
import settings from "../../config/routing/spooled.json" with { type: "json" };
import { contractsConfig } from "../contracts/config.js";
import { GatewayError } from "../contracts/errors.js";
import { isObject } from "../contracts/json.js";
import type { JsonObject, UpstreamTool } from "../contracts/types.js";
import { argumentDiagnostics } from "./argument-diagnostics.js";
import { routingConfig } from "./config.js";
import { argumentsRejected, argumentValidator } from "./tools.js";

const { codes, messages } = routingConfig.tools;
const { pointer } = routingConfig.tools.argument_diagnostics;
const { lengths, pattern, format, enumerated, constant, unique, regexp_flags: regexpFlags } = settings.keywords;
const stringType = settings.string_type as "string";
const numberType = settings.number_type as "number";
const arrayType = settings.array_type as "array";
const booleanType = settings.boolean_type as "boolean";
const encoding = contractsConfig.json.encoding as BufferEncoding;

export interface SpooledFacts {
  readonly characters: number;
  readonly bytes: number;
  readonly sha256: string;
}

export interface SpooledStrings {
  facts(value: string): SpooledFacts | undefined;
  read(value: string): string | undefined;
  digest(text: string): string;
}

interface Missed {
  readonly value: string;
  readonly keyword: string;
  readonly schema: unknown;
  readonly parentSchema: unknown;
}

function spooledLengths(value: unknown, spooled: SpooledStrings, found: Set<number>): Set<number> {
  if (typeof value === "string") {
    const facts = spooled.facts(value);
    if (facts !== undefined) found.add(facts.bytes);
  } else if (Array.isArray(value)) for (const entry of value) spooledLengths(entry, spooled, found);
  else if (isObject(value)) for (const entry of Object.values(value)) spooledLengths(entry, spooled, found);
  return found;
}

function canonical(value: unknown, spooled: SpooledStrings, lengthsSpooled: ReadonlySet<number>): unknown {
  if (typeof value === "string") {
    const facts = spooled.facts(value);
    if (facts !== undefined) return [facts.bytes, facts.sha256];
    const bytes = Buffer.byteLength(value, encoding);
    return lengthsSpooled.has(bytes) ? [bytes, spooled.digest(value)] : [value];
  }
  if (Array.isArray(value)) return value.map((entry) => canonical(entry, spooled, lengthsSpooled));
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map((name) => [name, canonical(value[name], spooled, lengthsSpooled)]));
  return value;
}

function matches(defined: Format, data: string): boolean {
  if (defined instanceof RegExp) return defined.test(data);
  if (typeof defined === "function") return defined(data) === true;
  if (typeof defined === "object") return matches(defined.validate as Format, data);
  return true;
}

function outsideLengths(parent: unknown, characters: number): boolean {
  if (!isObject(parent)) return false;
  return lengths.some(({ keyword, at_most: atMost }) => {
    const limit = parent[keyword];
    return typeof limit === "number" && (atMost ? characters > limit : characters < limit);
  });
}

function spoolAware(validator: Ajv, spooled: SpooledStrings, keyOf: (value: unknown) => string, missed: (entry: Missed) => void): void {
  let last: { readonly value: string; readonly text: string | undefined } | undefined;
  const text = (data: string): string | undefined => {
    if (spooled.facts(data) === undefined) return data;
    if (last?.value !== data) last = { value: data, text: spooled.read(data) };
    return last.text;
  };
  for (const [name, defined] of Object.entries(validator.formats)) {
    if (defined === undefined || defined === true || typeof defined === "object" && !(defined instanceof RegExp) && defined.type !== undefined && defined.type !== stringType) continue;
    const check = (data: string): boolean => {
      const content = text(data);
      if (content !== undefined) return matches(defined, content);
      missed({ value: data, keyword: format, schema: name, parentSchema: undefined });
      return false;
    };
    if (typeof defined !== "object" || defined instanceof RegExp) { validator.addFormat(name, check); continue; }
    const compare = defined.compare as ((left: string, right: string) => number | undefined) | undefined;
    validator.addFormat(name, { ...defined, validate: check, ...(compare === undefined ? {} : { compare: (left: string, right: string) => {
      const leftContent = text(left);
      const rightContent = text(right);
      if (leftContent !== undefined && rightContent !== undefined) return compare(leftContent, rightContent);
      for (const side of [left, right]) if (text(side) === undefined) missed({ value: side, keyword: format, schema: name, parentSchema: undefined });
      return undefined;
    } }) } as Format);
  }
  for (const { keyword, at_most: atMost } of lengths) {
    validator.removeKeyword(keyword);
    validator.addKeyword({ keyword, type: stringType, schemaType: numberType, validate: (limit: number, data: string) => {
      const length = spooled.facts(data)?.characters ?? [...data].length;
      return atMost ? length <= limit : length >= limit;
    } });
  }
  validator.removeKeyword(pattern);
  validator.addKeyword({ keyword: pattern, type: stringType, schemaType: stringType, validate: (source: string, data: string, parent?: unknown) => {
    const content = text(data);
    if (content !== undefined) return new RegExp(source, regexpFlags).test(content);
    if (outsideLengths(parent, spooled.facts(data)!.characters)) return true;
    missed({ value: data, keyword: pattern, schema: source, parentSchema: parent });
    return false;
  } });
  validator.removeKeyword(enumerated);
  validator.addKeyword({ keyword: enumerated, schemaType: arrayType, validate: (values: readonly unknown[], data: unknown) => {
    const key = keyOf(data);
    return values.some((value) => keyOf(value) === key);
  } });
  validator.removeKeyword(constant);
  validator.addKeyword({ keyword: constant, validate: (value: unknown, data: unknown) => keyOf(value) === keyOf(data) });
  validator.removeKeyword(unique);
  validator.addKeyword({ keyword: unique, type: arrayType, schemaType: booleanType, validate: (required: boolean, data: readonly unknown[]) => {
    if (!required) return true;
    const seen = new Set<string>();
    for (const entry of data) {
      const key = keyOf(entry);
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  } });
}

function escaped(name: string): string {
  return pointer.escapes.reduce((text, [from, to]) => text.replaceAll(from!, to!), name);
}

function placesOf(value: unknown, wanted: ReadonlySet<string>, path: string, found: Map<string, string[]>): Map<string, string[]> {
  if (typeof value === "string" && wanted.has(value)) {
    const known = found.get(value);
    if (known === undefined) found.set(value, [path]);
    else known.push(path);
  }
  else if (Array.isArray(value)) value.forEach((entry, index) => placesOf(entry, wanted, path + pointer.separator + String(index), found));
  else if (isObject(value)) for (const [name, entry] of Object.entries(value)) placesOf(entry, wanted, path + pointer.separator + escaped(name), found);
  return found;
}

function unavailable(tool: UpstreamTool, input: JsonObject, missed: readonly Missed[]): GatewayError {
  const places = placesOf(input, new Set(missed.map((entry) => entry.value)), "", new Map());
  const errors: ErrorObject[] = missed.flatMap((entry) => (places.get(entry.value) ?? []).map((instancePath) => ({
    keyword: entry.keyword, instancePath, schemaPath: "", params: {}, schema: entry.schema, ...(isObject(entry.parentSchema) ? { parentSchema: entry.parentSchema } : {}),
  })));
  return new GatewayError(settings.codes.unavailable, settings.messages.unavailable, argumentDiagnostics(tool.name, tool.inputSchema, input, errors));
}

export function validatedSpooled(tool: UpstreamTool, input: JsonObject, spooled: SpooledStrings | undefined): boolean {
  if (spooled === undefined) return false;
  const lengthsSpooled = spooledLengths(input, spooled, new Set());
  if (lengthsSpooled.size === 0) return false;
  const missed = new Map<string, Missed>();
  let valid: boolean;
  let errors: readonly ErrorObject[] = [];
  try {
    const validator = argumentValidator(tool.inputSchema);
    spoolAware(validator, spooled, (value) => JSON.stringify(canonical(value, spooled, lengthsSpooled)), (entry) => { missed.set(JSON.stringify([entry.value, entry.keyword, entry.schema]), entry); });
    const validate = validator.compile(tool.inputSchema);
    valid = validate(input) === true;
    errors = validate.errors ?? [];
  } catch { throw new GatewayError(codes.schema_unsupported, messages.schema_unsupported); }
  if (missed.size > 0) throw unavailable(tool, input, [...missed.values()]);
  if (valid) return true;
  throw argumentsRejected(tool, input, errors);
}
