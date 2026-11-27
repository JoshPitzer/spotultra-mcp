import type { Ajv, Format } from "ajv";
import settings from "../../config/routing/spooled.json" with { type: "json" };
import { GatewayError } from "../contracts/errors.js";
import { isObject } from "../contracts/json.js";
import type { JsonObject, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { argumentValidator } from "./tools.js";

const { codes, messages } = routingConfig.tools;
const { lengths, pattern, format, enumerated, constant, unique, regexp_flags: regexpFlags } = settings.keywords;
const stringType = settings.string_type as "string";
const numberType = settings.number_type as "number";
const arrayType = settings.array_type as "array";
const booleanType = settings.boolean_type as "boolean";

export interface SpooledStrings {
  characters(value: string): number | undefined;
  read(value: string): string | undefined;
  equals(spooled: string, other: string): boolean;
}

function holds(value: unknown, spooled: SpooledStrings): boolean {
  if (typeof value === "string") return spooled.characters(value) !== undefined;
  if (Array.isArray(value)) return value.some((entry) => holds(entry, spooled));
  return isObject(value) && Object.values(value).some((entry) => holds(entry, spooled));
}

function codePoints(value: string): number {
  return [...value].length;
}

function equal(left: unknown, right: unknown, spooled: SpooledStrings): boolean {
  if (typeof left === "string" && typeof right === "string") {
    if (spooled.characters(left) !== undefined) return spooled.equals(left, right);
    if (spooled.characters(right) !== undefined) return spooled.equals(right, left);
    return left === right;
  }
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((entry, index) => equal(entry, right[index], spooled));
  if (isObject(left) && isObject(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key], spooled));
  }
  return left === right;
}

function matches(defined: Format, data: string): boolean {
  if (defined instanceof RegExp) return defined.test(data);
  if (typeof defined === "function") return defined(data) === true;
  if (typeof defined === "object") return matches(defined.validate as Format, data);
  return true;
}

interface Place { readonly instancePath?: string }

type Unavailable = (keyword: string, place?: Place) => void;

function outsideLengths(parent: unknown, characters: number): boolean {
  if (!isObject(parent)) return false;
  return lengths.some(({ keyword, at_most: atMost }) => {
    const limit = parent[keyword];
    return typeof limit === "number" && (atMost ? characters > limit : characters < limit);
  });
}

function spoolAware(validator: Ajv, spooled: SpooledStrings, unavailable: Unavailable, fail: (keyword: string) => void): void {
  const text = (data: string): string | undefined => spooled.characters(data) === undefined ? data : spooled.read(data);
  for (const [name, defined] of Object.entries(validator.formats)) {
    if (defined === undefined || defined === true || typeof defined === "object" && !(defined instanceof RegExp) && defined.type !== undefined && defined.type !== stringType) continue;
    const check = (data: string): boolean => {
      const content = text(data);
      if (content !== undefined) return matches(defined, content);
      unavailable(format);
      return false;
    };
    if (typeof defined !== "object" || defined instanceof RegExp) { validator.addFormat(name, check); continue; }
    const compare = defined.compare as ((left: string, right: string) => number | undefined) | undefined;
    validator.addFormat(name, { ...defined, validate: check, ...(compare === undefined ? {} : { compare: (left: string, right: string) => {
      const leftContent = text(left);
      const rightContent = text(right);
      if (leftContent !== undefined && rightContent !== undefined) return compare(leftContent, rightContent);
      unavailable(format);
      return undefined;
    } }) } as Format);
  }
  for (const { keyword, at_most: atMost } of lengths) {
    validator.removeKeyword(keyword);
    validator.addKeyword({ keyword, type: stringType, schemaType: numberType, validate: (limit: number, data: string) => {
      const characters = spooled.characters(data);
      const fits = atMost ? (characters ?? codePoints(data)) <= limit : (characters ?? codePoints(data)) >= limit;
      if (!fits && characters !== undefined) fail(keyword);
      return fits;
    } });
  }
  validator.removeKeyword(pattern);
  validator.addKeyword({ keyword: pattern, type: stringType, schemaType: stringType, validate: (source: string, data: string, parent?: unknown, place?: Place) => {
    const content = text(data);
    if (content !== undefined) return new RegExp(source, regexpFlags).test(content);
    if (!outsideLengths(parent, spooled.characters(data)!)) unavailable(pattern, place);
    return false;
  } });
  validator.removeKeyword(enumerated);
  validator.addKeyword({ keyword: enumerated, schemaType: arrayType, validate: (values: readonly unknown[], data: unknown) => values.some((value) => equal(value, data, spooled)) });
  validator.removeKeyword(constant);
  validator.addKeyword({ keyword: constant, validate: (value: unknown, data: unknown) => equal(value, data, spooled) });
  validator.removeKeyword(unique);
  validator.addKeyword({ keyword: unique, type: arrayType, schemaType: booleanType, validate: (required: boolean, data: readonly unknown[]) => {
    if (!required) return true;
    for (let left = 0; left < data.length; left += 1) for (let right = left + 1; right < data.length; right += 1) if (equal(data[left], data[right], spooled)) return false;
    return true;
  } });
}

export function validatedSpooled(tool: UpstreamTool, input: JsonObject, spooled: SpooledStrings | undefined): boolean {
  if (spooled === undefined || !holds(input, spooled)) return false;
  let missed: { readonly keyword: string; readonly path: string } | undefined;
  let failed: string | undefined;
  let valid: boolean;
  let errors: readonly { readonly instancePath: string; readonly keyword: string }[] = [];
  try {
    const validator = argumentValidator(tool.inputSchema);
    spoolAware(validator, spooled, (keyword, place) => { missed ??= { keyword, path: place?.instancePath ?? "" }; }, (keyword) => { failed ??= keyword; });
    const validate = validator.compile(tool.inputSchema);
    valid = validate(input) === true;
    errors = validate.errors ?? [];
  } catch { throw new GatewayError(codes.schema_unsupported, messages.schema_unsupported); }
  if (missed !== undefined) throw new GatewayError(settings.codes.unavailable, settings.messages.unavailable, missed);
  if (valid) return true;
  const at = errors.find((error) => error.keyword === failed) ?? errors[0];
  const where = { path: at?.instancePath ?? "", keyword: failed ?? at?.keyword ?? "" };
  throw new GatewayError(codes.arguments_invalid, failed === undefined ? messages.arguments_invalid : settings.messages.length, where);
}
