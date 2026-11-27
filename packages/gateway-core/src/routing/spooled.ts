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
}

type Verdict = boolean | undefined;

function holds(value: unknown, spooled: SpooledStrings): boolean {
  if (typeof value === "string") return spooled.characters(value) !== undefined;
  if (Array.isArray(value)) return value.some((entry) => holds(entry, spooled));
  return isObject(value) && Object.values(value).some((entry) => holds(entry, spooled));
}

function codePoints(value: string): number {
  return [...value].length;
}

function equal(left: unknown, right: unknown, spooled: SpooledStrings): Verdict {
  if (typeof left === "string" && typeof right === "string") {
    const leftCount = spooled.characters(left);
    const rightCount = spooled.characters(right);
    if (leftCount === undefined && rightCount === undefined) return left === right;
    if (left === right) return true;
    return (leftCount ?? codePoints(left)) === (rightCount ?? codePoints(right)) ? undefined : false;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    return combined(left.map((entry, index) => equal(entry, right[index], spooled)));
  }
  if (isObject(left) && isObject(right)) {
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length || keys.some((key) => !Object.hasOwn(right, key))) return false;
    return combined(keys.map((key) => equal(left[key], right[key], spooled)));
  }
  return left === right;
}

function combined(verdicts: readonly Verdict[]): Verdict {
  if (verdicts.includes(false)) return false;
  return verdicts.includes(undefined) ? undefined : true;
}

function matches(defined: Format, data: string): boolean {
  if (defined instanceof RegExp) return defined.test(data);
  if (typeof defined === "function") return defined(data) === true;
  if (typeof defined === "object") return matches(defined.validate as Format, data);
  return true;
}

interface Place { readonly instancePath?: string }

function spoolAware(validator: Ajv, spooled: SpooledStrings, skip: (keyword: string, place?: Place) => void, fail: (keyword: string) => void): void {
  for (const [name, defined] of Object.entries(validator.formats)) {
    if (defined === undefined || defined === true || typeof defined === "object" && !(defined instanceof RegExp) && defined.type !== undefined && defined.type !== stringType) continue;
    const check = (data: string): boolean => {
      if (spooled.characters(data) === undefined) return matches(defined, data);
      skip(format);
      return false;
    };
    if (typeof defined !== "object" || defined instanceof RegExp) { validator.addFormat(name, check); continue; }
    const compare = defined.compare as ((left: string, right: string) => number | undefined) | undefined;
    validator.addFormat(name, { ...defined, validate: check, ...(compare === undefined ? {} : { compare: (left: string, right: string) => {
      if (spooled.characters(left) === undefined && spooled.characters(right) === undefined) return compare(left, right);
      skip(format);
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
  validator.addKeyword({ keyword: pattern, type: stringType, schemaType: stringType, validate: (source: string, data: string, _parent?: unknown, place?: Place) => {
    if (spooled.characters(data) === undefined) return new RegExp(source, regexpFlags).test(data);
    skip(pattern, place);
    return false;
  } });
  const decided = (keyword: string, verdict: Verdict, place?: Place): boolean => {
    if (verdict === undefined) skip(keyword, place);
    return verdict === true;
  };
  validator.removeKeyword(enumerated);
  validator.addKeyword({ keyword: enumerated, schemaType: arrayType, validate: (values: readonly unknown[], data: unknown, _parent?: unknown, place?: Place) => {
    const verdicts = values.map((value) => equal(value, data, spooled));
    return verdicts.includes(true) || decided(enumerated, verdicts.includes(undefined) ? undefined : false, place);
  } });
  validator.removeKeyword(constant);
  validator.addKeyword({ keyword: constant, validate: (value: unknown, data: unknown, _parent?: unknown, place?: Place) => decided(constant, equal(value, data, spooled), place) });
  validator.removeKeyword(unique);
  validator.addKeyword({ keyword: unique, type: arrayType, schemaType: booleanType, validate: (required: boolean, data: readonly unknown[], _parent?: unknown, place?: Place) => {
    if (!required) return true;
    const verdicts: Verdict[] = [];
    for (let left = 0; left < data.length; left += 1) for (let right = left + 1; right < data.length; right += 1) verdicts.push(equal(data[left], data[right], spooled));
    if (verdicts.includes(true)) return false;
    return decided(unique, verdicts.includes(undefined) ? undefined : true, place);
  } });
}

export function validatedSpooled(tool: UpstreamTool, input: JsonObject, spooled: SpooledStrings | undefined): boolean {
  if (spooled === undefined || !holds(input, spooled)) return false;
  let skipped: { readonly keyword: string; readonly path: string } | undefined;
  let failed: string | undefined;
  let valid: boolean;
  let errors: readonly { readonly instancePath: string; readonly keyword: string }[] = [];
  try {
    const validator = argumentValidator(tool.inputSchema);
    spoolAware(validator, spooled, (keyword, place) => { skipped ??= { keyword, path: place?.instancePath ?? "" }; }, (keyword) => { failed ??= keyword; });
    const validate = validator.compile(tool.inputSchema);
    valid = validate(input) === true;
    errors = validate.errors ?? [];
  } catch { throw new GatewayError(codes.schema_unsupported, messages.schema_unsupported); }
  if (skipped !== undefined) throw new GatewayError(codes.arguments_invalid, settings.messages.unchecked, skipped);
  if (valid) return true;
  const at = errors.find((error) => error.keyword === failed) ?? errors[0];
  const where = { path: at?.instancePath ?? "", keyword: failed ?? at?.keyword ?? "" };
  throw new GatewayError(codes.arguments_invalid, failed === undefined ? messages.arguments_invalid : settings.messages.length, where);
}
