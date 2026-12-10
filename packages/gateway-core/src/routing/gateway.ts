import { matchServers, matchTools, serverEntry, toolSummary } from "../catalog/search.js";
import { resolveUpstream } from "../catalog/resolve.js";
import { contractsConfig } from "../contracts/config.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import { jsonObject } from "../contracts/json.js";
import type { DiagnosticStore, Gateway, GatewayLimits, GatewayRequest, JsonObject, ResolvedUpstream, UpstreamDefinition, UpstreamProvider, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { catalogSearch } from "./catalog-search.js";
import { diagnosticError } from "./diagnostics.js";
import { parseRequest } from "./requests.js";
import "./result.js";
import { validatedSpooled, type SpooledStrings } from "./spooled.js";
import { admitTools, describeTool } from "./tools.js";
import { validateArguments } from "./argument-validation.js";
import { callTool } from "./call-tool.js";

const shared = contractsConfig.errors.codes;
const { kinds, sources } = contractsConfig.replies;
const { json_kind: jsonKind, detail_default: detailDefault, codes, messages } = routingConfig.gateway;
const { modes, operations_filters: operationsFilters } = routingConfig.requests;

export interface GatewayInput {
  readonly definitions: readonly UpstreamDefinition[];
  readonly limits: GatewayLimits;
  readonly upstream: UpstreamProvider;
  readonly spooled?: SpooledStrings;
  readonly diagnostics: DiagnosticStore;
  readonly directory?: () => Promise<readonly JsonObject[] | undefined>;
}

function bare(request: GatewayRequest): boolean {
  return request.server === undefined && request.tool === undefined && request.detail_level === undefined
    && request.offset === undefined && request.limit === undefined && request.context === undefined;
}

type Detail = NonNullable<GatewayRequest["detail_level"]>;

interface Listed {
  readonly definition: UpstreamDefinition;
  readonly info?: JsonObject;
  readonly instructions?: string;
  readonly tools?: readonly UpstreamTool[];
  readonly error?: JsonObject;
}

function chosen(tools: readonly UpstreamTool[], name: string): UpstreamTool {
  const exact = tools.find((entry) => entry.name === name);
  if (exact) return exact;
  const matches = tools.filter((entry) => entry.name.toLowerCase() === name.toLowerCase());
  if (matches.length > 1) throw new GatewayError(codes.tool_ambiguous, messages.tool_ambiguous, { tool: name, matches: matches.map((entry) => entry.name) });
  if (matches.length === 0) throw new GatewayError(codes.tool_not_found, messages.tool_not_found, { tool: name });
  return matches[0]!;
}

function validateLimits(limits: GatewayLimits): void {
  if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value <= 0)) {
    throw new GatewayError(codes.configuration_invalid, messages.limits_invalid);
  }
}

function contextFor(definition: UpstreamDefinition, context: Readonly<Record<string, string>> | undefined): Readonly<Record<string, string>> | undefined {
  if (definition.context.length === 0 || context === undefined) return undefined;
  return Object.fromEntries(definition.context.filter((key) => Object.hasOwn(context, key)).map((key) => [key, context[key]!]));
}

function errorEntry(error: GatewayError): JsonObject {
  return { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) };
}

export function createGateway(input: GatewayInput): Gateway {
  validateLimits(input.limits);
  const limits = Object.freeze({ ...input.limits });
  const definitions = structuredClone(input.definitions);
  if (new Set(definitions.map((entry) => entry.id.toLowerCase())).size !== definitions.length) {
    throw new GatewayError(codes.configuration_invalid, messages.identifiers_duplicate);
  }

  function unavailable(error: unknown, signal: AbortSignal | undefined): GatewayError {
    if (error instanceof GatewayError) return error;
    assertActive(signal);
    return new GatewayError(shared.upstream_unavailable, messages.upstream_failed);
  }

  async function listed(target: ResolvedUpstream, signal: AbortSignal | undefined): Promise<readonly UpstreamTool[]> {
    try {
      return admitTools(await input.upstream.listTools(target, signal), limits);
    } catch (error) {
      throw unavailable(error, signal);
    }
  }

  async function list(definition: UpstreamDefinition, request: GatewayRequest, signal: AbortSignal | undefined): Promise<Listed> {
    try {
      const target = resolveUpstream(definitions, definition.id, contextFor(definition, request.context));
      const [tools, info, instructions] = await Promise.all([
        listed(target, signal),
        input.upstream.serverInfo?.(target, signal).catch(() => undefined),
        input.upstream.serverInstructions?.(target, signal).catch(() => undefined),
      ]);
      return { definition, tools: matchTools(tools, request.tool), ...(info === undefined ? {} : { info }), ...(instructions ? { instructions } : {}) };
    } catch (error) {
      return { definition, error: errorEntry(unavailable(error, signal)) };
    }
  }

  function toolShape(tool: UpstreamTool, detail: Detail): JsonObject | string {
    if (detail === "names") return tool.name;
    return detail === "full" ? describeTool(tool) : toolSummary(tool);
  }

  function serverShape(entry: Listed, tools: readonly UpstreamTool[], detail: Detail): JsonObject {
    const base = detail === "names" ? { server_id: entry.definition.id } : serverEntry(entry.definition, entry.instructions === undefined);
    return {
      ...base,
      ...(detail === "names" || entry.info === undefined ? {} : { server_info: entry.info }),
      ...(detail === "names" || entry.instructions === undefined ? {} : { instructions: entry.instructions }),
      ...(entry.error === undefined ? { tools: tools.map((tool) => toolShape(tool, detail)) } : { error: entry.error }),
    };
  }

  async function search(request: GatewayRequest, signal: AbortSignal | undefined): Promise<JsonObject> {
    if (input.directory !== undefined && bare(request)) {
      const entries = await input.directory();
      assertActive(signal);
      if (entries !== undefined) return { kind: kinds.search, servers: [...entries] };
    }
    const detail: Detail = request.detail_level ?? detailDefault as Detail;
    const entries = await Promise.all(matchServers(definitions, request.server).map((definition) => list(definition, request, signal)));
    assertActive(signal);
    const kept = request.tool === undefined ? entries : entries.filter((entry) => entry.error !== undefined || entry.tools!.length > 0);
    const rows = kept.flatMap((entry): { entry: Listed; tool: UpstreamTool | undefined }[] => entry.tools === undefined || entry.tools.length === 0 ? [{ entry, tool: undefined }] : entry.tools.map((tool) => ({ entry, tool })));
    const paged = request.offset !== undefined || request.limit !== undefined;
    const offset = request.offset ?? 0;
    const shown = paged ? rows.slice(offset, request.limit === undefined ? undefined : offset + request.limit) : rows;
    const servers: JsonObject[] = [];
    for (let index = 0; index < shown.length;) {
      const entry = shown[index]!.entry;
      const tools: UpstreamTool[] = [];
      while (index < shown.length && shown[index]!.entry === entry) {
        const tool = shown[index]!.tool;
        if (tool !== undefined) tools.push(tool);
        index += 1;
      }
      servers.push(serverShape(entry, tools, detail));
    }
    const next = offset + shown.length;
    return {
      kind: kinds.search,
      detail_level: detail,
      servers,
      ...(paged ? { total: rows.length, offset, ...(request.limit === undefined ? {} : { limit: request.limit }), next_offset: next < rows.length ? next : null } : {}),
    };
  }

  async function operations(request: GatewayRequest, signal: AbortSignal | undefined): Promise<JsonObject> {
    const definition = definitions.find((entry) => entry.search_tool !== undefined);
    if (definition === undefined) throw new GatewayError(codes.operations_unavailable, messages.operations_unavailable);
    const target = resolveUpstream(definitions, definition.id, undefined);
    const tools = await listed(target, signal);
    assertActive(signal);
    const fields = request as unknown as Readonly<Record<string, unknown>>;
    const filters = Object.fromEntries(operationsFilters.flatMap((field) => typeof fields[field] === "string" ? [[field, fields[field] as string]] : []));
    const part = await catalogSearch({ upstream: input.upstream, target, tools, declaration: definition.search_tool!, filters, ...(request.query === undefined ? {} : { query: request.query }), ...(request.offset === undefined ? {} : { offset: request.offset }), ...(request.limit === undefined ? {} : { limit: request.limit }), max_depth: limits.json_max_depth - 1, signal });
    return { kind: kinds.operation_search, server_id: definition.id, ...part };
  }

  async function run(value: unknown, signal?: AbortSignal): Promise<JsonObject> {
    assertActive(signal);
    const request = parseRequest(value, limits);
    const finish = (reply: JsonObject): JsonObject => {
      assertActive(signal);
      return jsonObject(reply, undefined, limits.json_max_depth, jsonKind);
    };
    if (request.mode === modes.search) return finish(await search(request, signal));
    if (request.mode === modes.operations) return finish(await operations(request, signal));
    const target = resolveUpstream(definitions, request.server_id!, request.context);
    try {
      const tools = await listed(target, signal);
      assertActive(signal);
      const origin = { server_id: target.definition.id, source: target.definition.source ?? sources.unknown };
      const tool = chosen(tools, request.tool!);
      if (!validatedSpooled(tool, request.arguments!, input.spooled)) validateArguments(tool, request.arguments!);
      return await callTool({ services: input, target, tool, arguments: request.arguments!, origin, limits, signal, finish });
    } catch (error) {
      throw unavailable(error, signal);
    }
  }

  return {
    async execute(value: unknown, signal?: AbortSignal): Promise<JsonObject> {
      try {
        return await run(value, signal);
      } catch (error) {
        if (error instanceof GatewayError) throw await diagnosticError(error, limits, input.diagnostics);
        throw error;
      }
    },
  };
}
