import { Ajv, type Plugin } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule, { type FormatsPluginOptions } from "ajv-formats";
import { GatewayError } from "../contracts/errors.js";
import { digestJson, jsonObject } from "../contracts/json.js";
import type { GatewayLimits, JsonObject, UpstreamTool } from "../contracts/types.js";

const addFormats = addFormatsModule as unknown as Plugin<FormatsPluginOptions>;

export function admitTools(value: readonly UpstreamTool[], limits: GatewayLimits): readonly UpstreamTool[] {
  if (!Array.isArray(value)) throw new GatewayError("upstream_catalog_invalid", "The upstream returned an invalid tool catalog.");
  const names = new Set<string>();
  return value.map((entry) => {
    const tool = jsonObject(entry, limits.output_max_bytes, limits.json_max_depth, "upstream_tool");
    if (typeof tool.name !== "string" || tool.name.length === 0 || names.has(tool.name)) {
      throw new GatewayError("upstream_catalog_invalid", "The upstream catalog contains missing or duplicate tool names.");
    }
    names.add(tool.name);
    jsonObject(tool.inputSchema, limits.output_max_bytes, limits.json_max_depth, "upstream_schema");
    if (tool.outputSchema !== undefined) jsonObject(tool.outputSchema, limits.output_max_bytes, limits.json_max_depth, "upstream_schema");
    if (tool.annotations !== undefined) jsonObject(tool.annotations, limits.output_max_bytes, limits.json_max_depth, "upstream_annotations");
    if ((tool.description !== undefined && typeof tool.description !== "string") || (tool.title !== undefined && typeof tool.title !== "string")) {
      throw new GatewayError("upstream_catalog_invalid", "The upstream tool metadata is invalid.");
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

export function validateArguments(tool: UpstreamTool, input: JsonObject): void {
  try {
    const dialect = tool.inputSchema.$schema;
    const options = { strict: false, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false, ownProperties: true, addUsedSchema: false } as const;
    const validator = typeof dialect === "string" && dialect.includes("2020-12")
      ? new Ajv2020(options)
      : typeof dialect === "string" && dialect.includes("2019-09")
        ? new Ajv2019(options)
        : new Ajv(options);
    addFormats(validator);
    const validate = validator.compile(tool.inputSchema);
    if (!validate(input)) {
      throw new GatewayError("arguments_invalid", "The arguments do not match the upstream tool's input schema.");
    }
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError("upstream_schema_unsupported", "The upstream input schema could not be validated safely.");
  }
}
