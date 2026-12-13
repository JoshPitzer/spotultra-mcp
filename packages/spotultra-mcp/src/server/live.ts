import { GatewayError, isObject, type Gateway, type JsonObject, type JsonValue, type ServerTools, type UpstreamTool } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";

interface Field {
  readonly path: string;
  readonly top: string;
  readonly member: JsonValue;
  readonly required: boolean;
}

export function liveInstructions(configuration: ApplicationConfiguration, gateway: Pick<Gateway, "describe">): (request: JsonObject, signal?: AbortSignal) => Promise<JsonObject> {
  const { arguments: names, reply, errors, sources, live } = configuration.settings.instructions_files;
  const { schema: keywords, nested_separator: separator } = live;
  const represented: readonly string[] = Object.values(keywords);

  const table = (columns: readonly string[], rows: JsonValue[][]): JsonObject => ({ [live.table.columns]: [...columns], [live.table.rows]: rows });
  const present = (key: string, value: JsonValue | undefined): JsonObject => value === undefined || (isObject(value) && Object.keys(value).length === 0) ? {} : { [key]: value };
  const unrepresented = (schema: JsonObject): JsonObject => Object.fromEntries(Object.entries(schema).filter(([key]) => !represented.includes(key)));
  const definitions = (schema: JsonObject): JsonObject => Object.fromEntries(Object.entries(schema).filter(([key]) => live.definitions.includes(key)));

  function flattened(schema: JsonObject, prefix = "", top?: string): Field[] {
    const properties = schema[keywords.properties];
    const required = schema[keywords.required];
    if (!isObject(properties)) return [];
    return Object.entries(properties).flatMap(([name, member]) => {
      const field = { path: prefix + name, top: top ?? name, member, required: Array.isArray(required) && required.includes(name) };
      return [field, ...(isObject(member) ? flattened(member, field.path + separator, field.top) : [])];
    });
  }

  function parameters(listed: readonly Field[]): JsonObject {
    const rows = listed.map(({ path, member, required }) => {
      const field = isObject(member) ? member : {};
      return [path, field[keywords.type] ?? null, required, field[keywords.description] ?? null];
    });
    const extras = listed.map(({ path, member }) => [path, isObject(member) ? unrepresented(member) : member] as const);
    const schemas = Object.fromEntries(extras.filter(([, rest]) => !isObject(rest) || Object.keys(rest).length > 0));
    return { [reply.parameters]: table(live.parameter_columns, rows), ...present(reply.parameter_schemas, schemas) };
  }

  function toolReply(tool: UpstreamTool, asked: JsonValue | undefined): JsonObject {
    const listed = flattened(tool.inputSchema);
    const named = { [reply.tool]: tool.name };
    if (!Array.isArray(asked)) return { ...named, ...present(reply.description, tool.description), ...parameters(listed), ...present(reply.tool_schema, unrepresented(tool.inputSchema)) };
    const wanted = asked.map(String);
    const available = listed.filter(({ path, top }) => path === top).map(({ top }) => top);
    const missing = wanted.filter((name) => !available.includes(name));
    if (missing.length > 0) throw new GatewayError(errors.parameter_unknown.code, errors.parameter_unknown.message, { [reply.not_available]: missing, [reply.available]: available });
    return { ...named, ...parameters(listed.filter(({ top }) => wanted.includes(top))), ...present(reply.tool_schema, definitions(tool.inputSchema)) };
  }

  function serverReply(described: ServerTools): JsonObject {
    const rows = described.tools.map((tool) => [tool.name, tool.description ?? null]);
    return { ...present(reply.instructions, described.instructions), [reply.tools]: table(live.tool_columns, rows) };
  }

  return async (request, signal) => {
    const { [names.parameter]: asked, ...fields } = request;
    const described = await gateway.describe(fields, signal);
    const origin = { [reply.server_id]: described.server_id, [reply.source]: sources.live };
    return { ...origin, ...(described.tool === undefined ? serverReply(described) : toolReply(described.tool, asked)) };
  };
}
