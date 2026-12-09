import { GatewayError } from "../contracts/errors.js";
import { contractsConfig } from "../contracts/config.js";
import { digestJson, jsonObject } from "../contracts/json.js";
import type { GatewayLimits, JsonObject, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";

const shared = contractsConfig.errors.codes;
const { json_kinds: kinds, messages } = routingConfig.tools;

export function admitTools(value: readonly UpstreamTool[], limits: GatewayLimits): readonly UpstreamTool[] {
  if (!Array.isArray(value)) throw new GatewayError(shared.upstream_catalog_invalid, messages.catalog_not_array);
  const names = new Set<string>();
  return value.map((entry) => {
    const tool = jsonObject(entry, undefined, limits.json_max_depth, kinds.tool);
    if (typeof tool.name !== "string" || tool.name.length === 0 || names.has(tool.name)) {
      throw new GatewayError(shared.upstream_catalog_invalid, messages.tool_names);
    }
    names.add(tool.name);
    jsonObject(tool.inputSchema, undefined, limits.json_max_depth, kinds.schema);
    if (tool.outputSchema !== undefined) jsonObject(tool.outputSchema, undefined, limits.json_max_depth, kinds.schema);
    if (tool.annotations !== undefined) jsonObject(tool.annotations, undefined, limits.json_max_depth, kinds.annotations);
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
