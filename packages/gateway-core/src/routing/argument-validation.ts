import { Ajv, type ErrorObject, type Plugin } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule, { type FormatsPluginOptions } from "ajv-formats";
import { GatewayError } from "../contracts/errors.js";
import { canonicalJson } from "../contracts/json.js";
import type { JsonObject, JsonValue, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { argumentDiagnostics, diagnosedMessage } from "./argument-diagnostics.js";
import { keyedEnum, keyedUniqueItems } from "./comparisons.js";

const addFormats = addFormatsModule as unknown as Plugin<FormatsPluginOptions>;
const { dialects, codes, messages } = routingConfig.tools;

export function argumentValidator(schema: JsonObject): Ajv {
  const dialect = schema.$schema;
  const options = { strict: false, allErrors: true, verbose: true, coerceTypes: false, useDefaults: false, removeAdditional: false, ownProperties: true, addUsedSchema: false } as const;
  const validator = typeof dialect === "string" && dialect.includes(dialects.draft_2020_12)
    ? new Ajv2020(options)
    : typeof dialect === "string" && dialect.includes(dialects.draft_2019_09)
      ? new Ajv2019(options)
      : new Ajv(options);
  addFormats(validator);
  const key = (value: unknown): string => canonicalJson(value as JsonValue);
  keyedUniqueItems(validator, key);
  keyedEnum(validator, key);
  return validator;
}

export function argumentsRejected(tool: UpstreamTool, input: JsonObject, errors: readonly ErrorObject[]): GatewayError {
  return new GatewayError(codes.arguments_invalid, diagnosedMessage(messages.arguments_invalid), argumentDiagnostics(tool.inputSchema, input, errors));
}

export function validateArguments(tool: UpstreamTool, input: JsonObject): void {
  try {
    const validate = argumentValidator(tool.inputSchema).compile(tool.inputSchema);
    if (!validate(input)) throw argumentsRejected(tool, input, validate.errors ?? []);
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError(codes.schema_unsupported, messages.schema_unsupported);
  }
}
