import type { ToolAnnotations } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spotultra/gateway-core";

export interface ExposedToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly input_schema: JsonObject;
  readonly annotations: ToolAnnotations;
}

export interface ExposedTool extends ExposedToolDefinition {
  readonly target: { readonly server_id: string; readonly tool: string };
}
