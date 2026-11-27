import { Ajv, type ErrorObject, type Plugin } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule, { type FormatsPluginOptions } from "ajv-formats";
import { GatewayError } from "../contracts/errors.js";
import { contractsConfig } from "../contracts/config.js";
import { canonicalJson, digestJson, jsonObject } from "../contracts/json.js";
import type { GatewayLimits, JsonObject, JsonValue, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { argumentDiagnostics } from "./argument-diagnostics.js";
import { keyedEnum, keyedUniqueItems } from "./comparisons.js";

const addFormats = addFormatsModule as unknown as Plugin<FormatsPluginOptions>;
const shared = contractsConfig.errors.codes;
const { json_kinds: kinds, dialects, codes, messages } = routingConfig.tools;

export function admitTools(value: readonly UpstreamTool[], limits: GatewayLimits): readonly UpstreamTool[] {
  if (!Array.isArray(value)) throw new GatewayError(shared.upstream_catalog_invalid, messages.catalog_not_array);
  const names = new Set<string>();
  return value.map((entry) => {
    const tool = jsonObject(entry, limits.output_max_bytes, limits.json_max_depth, kinds.tool);
    if (typeof tool.name !== "string" || tool.name.length === 0 || names.has(tool.name)) {
      throw new GatewayError(shared.upstream_catalog_invalid, messages.tool_names);
    }
    names.add(tool.name);
    jsonObject(tool.inputSchema, limits.output_max_bytes, limits.json_max_depth, kinds.schema);
    if (tool.outputSchema !== undefined) jsonObject(tool.outputSchema, limits.output_max_bytes, limits.json_max_depth, kinds.schema);
    if (tool.annotations !== undefined) jsonObject(tool.annotations, limits.output_max_bytes, limits.json_max_depth, kinds.annotations);
    if ((tool.description !== undefined && typeof tool.description !== "string") || (tool.title !== undefined && typeof tool.title !== "string")) {
      throw new GatewayError(shared.upstream_catalog_invalid, messages.tool_metadata);
    }
    return structuredClone(tool) as unknown as UpstreamTool;
  });
}

export function describeTool(tool: UpstreamTool): JsonObject {
  return {
    tool: tool.name,
    ...(tool.title === undefined ? {} : { title: tool.title }),
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
    ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
  };
}

export function toolDigest(tool: UpstreamTool): string {
  return digestJson(tool as unknown as JsonObject);
}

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
  return new GatewayError(codes.arguments_invalid, messages.arguments_invalid, argumentDiagnostics(tool.name, tool.inputSchema, input, errors));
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
