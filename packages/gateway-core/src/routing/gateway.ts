import { resolveUpstream } from "../catalog/resolve.js";
import { contractsConfig } from "../contracts/config.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import { jsonObject } from "../contracts/json.js";
import type { DiagnosticStore, Gateway, GatewayLimits, GatewayRequest, JsonObject, ResolvedUpstream, ServerDescription, UpstreamDefinition, UpstreamProvider, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { catalogSearch } from "./catalog-search.js";
import { diagnosticError } from "./diagnostics.js";
import { parseRequest } from "./requests.js";
import "./result.js";
import { validatedSpooled, type SpooledStrings } from "./spooled.js";
import { admitTools } from "./tools.js";
import { validateArguments } from "./argument-validation.js";
import { callTool } from "./call-tool.js";

const shared = contractsConfig.errors.codes;
const { kinds, sources } = contractsConfig.replies;
const { json_kind: jsonKind, listed_tools_field: listedToolsField, codes, messages } = routingConfig.gateway;
const { kinds: requestKinds, operations_filters: operationsFilters } = routingConfig.requests;

interface GatewayInput {
  readonly definitions: readonly UpstreamDefinition[];
  readonly limits: GatewayLimits;
  readonly upstream: UpstreamProvider;
  readonly spooled?: SpooledStrings;
  readonly diagnostics: DiagnosticStore;
  readonly directory?: () => Promise<readonly JsonObject[] | undefined>;
}

function chosen(tools: readonly UpstreamTool[], name: string): UpstreamTool {
  const exact = tools.find((entry) => entry.name === name);
  if (exact) return exact;
  const matches = tools.filter((entry) => entry.name.toLowerCase() === name.toLowerCase());
  if (matches.length > 1) throw new GatewayError(codes.tool_ambiguous, messages.tool_ambiguous, { tool: name, matches: matches.map((entry) => entry.name) });
  if (matches.length === 0) throw new GatewayError(codes.tool_not_found, messages.tool_not_found, { tool: name, [listedToolsField]: tools.map((entry) => entry.name) });
  return matches[0]!;
}

function validateLimits(limits: GatewayLimits): void {
  if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value <= 0)) {
    throw new GatewayError(codes.configuration_invalid, messages.limits_invalid);
  }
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

  async function search(signal: AbortSignal | undefined): Promise<JsonObject> {
    const entries = await input.directory?.();
    assertActive(signal);
    if (entries === undefined) throw new GatewayError(codes.directory_unavailable, messages.directory_unavailable);
    return { kind: kinds.search, servers: [...entries] };
  }

  async function operations(request: GatewayRequest, signal: AbortSignal | undefined): Promise<JsonObject> {
    const definition = definitions.find((entry) => entry.search_tool !== undefined);
    if (definition === undefined) throw new GatewayError(codes.operations_unavailable, messages.operations_unavailable);
    const target = resolveUpstream(definitions, definition.id, undefined);
    const tools = await listed(target, signal);
    assertActive(signal);
    const fields = request as unknown as Readonly<Record<string, unknown>>;
    const filters = Object.fromEntries(operationsFilters.flatMap((field) => typeof fields[field] === "string" ? [[field, fields[field] as string]] : []));
    const part = await catalogSearch({ upstream: input.upstream, target, tools, declaration: definition.search_tool!, filters, ...(request.dimensions === undefined ? {} : { dimensions: request.dimensions }), ...(request.offset === undefined ? {} : { offset: request.offset }), ...(request.limit === undefined ? {} : { limit: request.limit }), max_depth: limits.json_max_depth - 1, signal });
    return { kind: kinds.operation_search, server_id: definition.id, ...part };
  }

  function finisher(signal: AbortSignal | undefined): (reply: JsonObject) => JsonObject {
    return (reply) => {
      assertActive(signal);
      return jsonObject(reply, undefined, limits.json_max_depth, jsonKind);
    };
  }

  async function searchOperations(value: unknown, signal?: AbortSignal): Promise<JsonObject> {
    assertActive(signal);
    const request = parseRequest(value, limits, requestKinds.operations);
    return finisher(signal)(await operations(request, signal));
  }

  async function searchServers(value: unknown, signal?: AbortSignal): Promise<JsonObject> {
    assertActive(signal);
    parseRequest(value, limits, requestKinds.search);
    return finisher(signal)(await search(signal));
  }

  async function describeServer(value: unknown, signal?: AbortSignal): Promise<ServerDescription> {
    assertActive(signal);
    const request = parseRequest(value, limits, requestKinds.describe);
    const target = resolveUpstream(definitions, request.server_id!, request.context);
    try {
      const tools = await listed(target, signal);
      assertActive(signal);
      const server = { server_id: target.definition.id };
      if (request.tool !== undefined) return { ...server, tool: chosen(tools, request.tool) };
      const instructions = await input.upstream.serverInstructions?.(target, signal);
      assertActive(signal);
      return { ...server, ...(instructions === undefined ? {} : { instructions }), tools };
    } catch (error) {
      throw unavailable(error, signal);
    }
  }

  async function run(value: unknown, signal?: AbortSignal): Promise<JsonObject> {
    assertActive(signal);
    const request = parseRequest(value, limits, requestKinds.call);
    const args = request.arguments ?? {};
    const finish = finisher(signal);
    const target = resolveUpstream(definitions, request.server_id!, request.context);
    try {
      const tools = await listed(target, signal);
      assertActive(signal);
      const origin = { server_id: target.definition.id, source: target.definition.source ?? sources.unknown };
      const tool = chosen(tools, request.tool!);
      if (!validatedSpooled(tool, args, input.spooled)) validateArguments(tool, args);
      return await callTool({ services: input, target, tool, arguments: args, origin, limits, signal, finish });
    } catch (error) {
      throw unavailable(error, signal);
    }
  }

  async function diagnosed<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof GatewayError) throw await diagnosticError(error, limits, input.diagnostics);
      throw error;
    }
  }

  return {
    execute: (value: unknown, signal?: AbortSignal) => diagnosed(() => run(value, signal)),
    operations: (value: unknown, signal?: AbortSignal) => diagnosed(() => searchOperations(value, signal)),
    search: (value: unknown, signal?: AbortSignal) => diagnosed(() => searchServers(value, signal)),
    describe: (value: unknown, signal?: AbortSignal) => diagnosed(() => describeServer(value, signal)),
  };
}
