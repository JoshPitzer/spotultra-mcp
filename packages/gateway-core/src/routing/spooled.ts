import { Ajv, type Format, type Plugin } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule, { type FormatsPluginOptions } from "ajv-formats";
import settings from "../../config/routing/spooled.json" with { type: "json" };
import { GatewayError } from "../contracts/errors.js";
import { isObject } from "../contracts/json.js";
import type { JsonObject, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";

const addFormats = addFormatsModule as unknown as Plugin<FormatsPluginOptions>;
const { dialects, codes, messages } = routingConfig.tools;
const { lengths, pattern, format, regexp_flags: regexpFlags } = settings.keywords;
const stringType = settings.string_type as "string";
const numberType = settings.number_type as "number";

export interface SpooledStrings {
  characters(value: string): number | undefined;
}

function holds(value: unknown, spooled: SpooledStrings): boolean {
  if (typeof value === "string") return spooled.characters(value) !== undefined;
  if (Array.isArray(value)) return value.some((entry) => holds(entry, spooled));
  return isObject(value) && Object.values(value).some((entry) => holds(entry, spooled));
}

function validatorFor(schema: JsonObject): Ajv {
  const dialect = schema.$schema;
  const options = { strict: false, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false, ownProperties: true, addUsedSchema: false } as const;
  return typeof dialect === "string" && dialect.includes(dialects.draft_2020_12)
    ? new Ajv2020(options)
    : typeof dialect === "string" && dialect.includes(dialects.draft_2019_09)
      ? new Ajv2019(options)
      : new Ajv(options);
}

function matches(defined: Format, data: string): boolean {
  if (defined instanceof RegExp) return defined.test(data);
  if (typeof defined === "function") return defined(data) === true;
  if (typeof defined === "object") return matches(defined.validate as Format, data);
  return true;
}

export function validatedSpooled(tool: UpstreamTool, input: JsonObject, spooled: SpooledStrings | undefined): boolean {
  if (spooled === undefined || !holds(input, spooled)) return false;
  let refused: string | undefined;
  const validator = validatorFor(tool.inputSchema);
  addFormats(validator);
  for (const [name, defined] of Object.entries(validator.formats)) {
    if (defined === undefined || defined === true || typeof defined === "object" && !(defined instanceof RegExp) && defined.type !== undefined && defined.type !== stringType) continue;
    const check = (data: string): boolean => {
      if (spooled.characters(data) === undefined) return matches(defined, data);
      refused ??= format;
      return false;
    };
    validator.addFormat(name, typeof defined === "object" && !(defined instanceof RegExp) ? { ...defined, validate: check } as Format : check);
  }
  for (const { keyword, at_most: atMost } of lengths) {
    validator.removeKeyword(keyword);
    validator.addKeyword({ keyword, type: stringType, schemaType: numberType, validate: (limit: number, data: string) => {
      const characters = spooled.characters(data);
      const length = characters ?? [...data].length;
      const fits = atMost ? length <= limit : length >= limit;
      if (!fits && characters !== undefined) refused ??= keyword;
      return fits;
    } });
  }
  validator.removeKeyword(pattern);
  validator.addKeyword({ keyword: pattern, type: stringType, schemaType: stringType, validate: (source: string, data: string) => {
    if (spooled.characters(data) === undefined) return new RegExp(source, regexpFlags).test(data);
    refused ??= pattern;
    return false;
  } });
  let validate: ReturnType<Ajv["compile"]>;
  let valid: boolean;
  try {
    validate = validator.compile(tool.inputSchema);
    valid = validate(input) === true;
  } catch { throw new GatewayError(codes.schema_unsupported, messages.schema_unsupported); }
  if (valid) return true;
  const errors = validate.errors ?? [];
  const at = errors.find((error) => error.keyword === refused) ?? errors[0];
  const where = { path: at?.instancePath ?? "", keyword: refused ?? at?.keyword ?? "" };
  if (refused === undefined) throw new GatewayError(codes.arguments_invalid, messages.arguments_invalid, where);
  throw new GatewayError(codes.arguments_invalid, refused === pattern || refused === format ? settings.messages.unchecked : settings.messages.length, where);
}
