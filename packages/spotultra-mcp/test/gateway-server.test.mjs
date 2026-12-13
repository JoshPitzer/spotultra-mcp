import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createGateway, GatewayError } from "@spotultra/gateway-core";
import { apiOperationsServer } from "@spotultra/server-api-operations";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createGatewayServer } from "../dist/server/create-server.js";
import { searchTool as searchHandler } from "../dist/server/instructions.js";
import { createDiagnosticStore } from "../dist/presentation/diagnostics.js";
import { legacyFixture, provider, tool as fixtureTool } from "./upstream-http-fixture.mjs";

const cli = new URL("../dist/cli.mjs", import.meta.url);

async function configuration(t, profile) {
  const home = await mkdtemp(join(tmpdir(), "spotultra-config-regression-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, "profile.json");
  if (profile) await writeFile(path, JSON.stringify(profile));
  return loadConfiguration(cli.href, { home, profile: path, auth_mode: "own-app" });
}

const dimensionsSchema = apiOperationsServer.searchSchema().properties[apiOperationsServer.search_tool.dimensions_argument];
const searchParts = { dimensions_schema: dimensionsSchema, compactSearch: apiOperationsServer.compactSearch };

async function pair(t, execute, operations = async () => ({}), search = async () => ({}), compactSearch = apiOperationsServer.compactSearch) {
  const config = await configuration(t);
  const server = createGatewayServer(config, { execute, operations, search }, { dimensions_schema: dimensionsSchema, compactSearch });
  const client = new Client({ name: "gateway-regression", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport, { timeout: 2000, maxTotalTimeout: 2000 });
  const tools = await client.listTools();
  assert.deepEqual(tools.tools.map((tool) => tool.name), [config.settings.tool.name, config.settings.tools.instructions.name]);
  return { client, tool: tools.tools[0], search: tools.tools[1] };
}

function request() {
  return { server_id: "microsoft/test", tool: "synthetic", arguments: {} };
}

test("broker propagates upstream tool failure to top-level isError and returns its content blocks unchanged", async (t) => {
  const reply = { isError: true, content: [{ type: "text", text: "synthetic failure" }] };
  const { client, tool } = await pair(t, async () => reply);
  const result = await client.callTool({ name: tool.name, arguments: request() }, { toolDefinition: tool });
  assert.equal(result.isError, true);
  assert.deepEqual(result.content, reply.content);
});

test("broker propagates successful tool result with isError false and returns its content blocks unchanged", async (t) => {
  const reply = { isError: false, content: [{ type: "text", text: JSON.stringify({ value: "synthetic \"success\"" }) }, { type: "text", text: "second" }] };
  const { client, tool } = await pair(t, async () => reply);
  const result = await client.callTool({ name: tool.name, arguments: request() }, { toolDefinition: tool });
  assert.equal(result.isError, false);
  assert.deepEqual(result.content, reply.content);
});

test("broker preserves typed gateway error and does not publish raw unexpected errors", async (t) => {
  const { client, tool } = await pair(t, async (input) => {
    if (input.server_id === "typed") throw new GatewayError("synthetic_error", "Safe error", { safe: true });
    throw new Error("synthetic-private-diagnostic");
  });
  const typed = await client.callTool({ name: tool.name, arguments: { server_id: "typed", tool: "synthetic", arguments: {} } }, { toolDefinition: tool });
  assert.equal(typed.isError, true);
  assert.equal(typed.content[0].type, "text");
  assert.equal(typed.content[0].text, '{"error":{"code":"synthetic_error","message":"Safe error","details":{"safe":true}}}');
  const unknown = await client.callTool({ name: tool.name, arguments: { server_id: "untyped", tool: "synthetic", arguments: {} } }, { toolDefinition: tool });
  assert.equal(unknown.isError, true);
  assert.equal(unknown.content[0].type, "text");
  assert.equal(unknown.content[0].text, '{"error":{"code":"gateway_unavailable","message":"The gateway could not complete the request."}}');
  assert.equal(JSON.stringify(unknown).includes("synthetic-private-diagnostic"), false);
});

const microsoftError = {
  code: -32603,
  message: "Power BI is having trouble right now. Please try again in a moment. RootActivityId: 00000000-0000-0000-0000-000000000000.",
  data: { "error-code": "HTTP_500", "status-code": "InternalServerError" },
};

async function upstreamGateway(t, response, limits = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-diagnostics-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = await loadConfiguration(cli.href, { home: join(directory, "state"), data_home: join(directory, "spotultra-data"), profile: join(directory, "profile.json"), auth_mode: "own-app" });
  await mkdir(config.data_home);
  const fixture = await legacyFixture(t, { call: async () => response });
  const upstream = provider();
  const definition = { ...fixture.target.definition, id: "microsoft/powerbi-fixture" };
  const gateway = createGateway({ definitions: [definition], limits: { ...config.settings.gateway_limits, ...limits }, upstream, diagnostics: createDiagnosticStore(config) });
  const server = createGatewayServer(config, gateway, searchParts);
  const client = new Client({ name: "gateway-diagnostics", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close(), upstream.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport, { timeout: 2000, maxTotalTimeout: 2000 });
  const [gatewayTool] = (await client.listTools()).tools;
  const result = await client.callTool({ name: gatewayTool.name, arguments: { server_id: definition.id, tool: fixtureTool.name, arguments: {} } }, { toolDefinition: gatewayTool });
  return { result, fixture, downloads: join(config.data_home, config.settings.data.downloads_directory) };
}

test("a Microsoft protocol error reaches the caller with its code, message and data, nested fields kept and credentials redacted", async (t) => {
  const credential = "fixture-credential-value";
  const data = {
    ...microsoftError.data,
    "x-unfamiliar": { nested: { trace: ["first", { depth: 3, reason: null }] }, authorization: `Bearer ${credential}`, note: `retry with Bearer ${credential}-text`, accessToken: credential },
  };
  const { result, fixture } = await upstreamGateway(t, { rpcError: { ...microsoftError, data } });
  assert.equal(result.isError, true);
  assert.equal(fixture.state.calls, 1);
  const text = result.content[0].text;
  assert.equal(text.includes(credential), false);
  const { error } = JSON.parse(text);
  assert.equal(error.code, "upstream_protocol_error");
  assert.deepEqual(error.details, {
    protocol_code: microsoftError.code,
    protocol_message: microsoftError.message,
    protocol_data: {
      ...microsoftError.data,
      "x-unfamiliar": { nested: { trace: ["first", { depth: 3, reason: null }] }, authorization: "[redacted]", note: "retry with Bearer [redacted]", accessToken: "[redacted]" },
    },
    execution_outcome: "not_established",
  });
});

test("the broker delivers every row of a successful large upstream reply", async (t) => {
  const rows = Array.from({ length: 4500 }, (_, index) => ({ id: index, name: `Regional sales reporting workspace ${index}` }));
  assert.ok(Buffer.byteLength(JSON.stringify(rows)) > 256 * 1024);
  const response = { content: [{ type: "text", text: JSON.stringify({ rows }) }] };
  const { result, fixture } = await upstreamGateway(t, response);
  assert.equal(result.isError, false);
  assert.deepEqual(result.content, response.content);
  assert.equal(fixture.state.calls, 1);
});

test("the broker returns a complete report definition larger than eight MiB in a single tool call", async (t) => {
  const definition = { parts: [{ path: "StaticResources/image.png", payloadType: "InlineBase64", payload: Buffer.alloc(7 * 1024 * 1024, 1).toString("base64") }] };
  const text = JSON.stringify(definition);
  const { result, fixture } = await upstreamGateway(t, { content: [{ type: "text", text }] });
  assert.equal(result.isError, false);
  assert.equal(result.content.length, 1);
  assert.ok(result.content[0].text === text);
  assert.equal(fixture.state.calls, 1);
});

test("a Microsoft protocol error too large for the reply is flagged as shortened and saved complete and redacted", async (t) => {
  const credential = "fixture-credential-value";
  const data = { ...microsoftError.data, "x-unfamiliar": { large: "x".repeat(8192), password: credential } };
  const { result, downloads } = await upstreamGateway(t, { rpcError: { ...microsoftError, data } }, { diagnostic_inline_bytes: 4096 });
  assert.equal(result.isError, true);
  const text = result.content[0].text;
  assert.equal(text.includes(credential), false);
  const { error } = JSON.parse(text);
  assert.equal(error.code, "upstream_protocol_error");
  const { diagnostic_file: file, next_step: nextStep, ...shortened } = error.details;
  assert.deepEqual(shortened, { protocol_code: microsoftError.code, protocol_message: microsoftError.message, execution_outcome: "not_established", diagnostic_truncated: true });
  assert.equal(typeof nextStep, "string");
  assert.ok(file.startsWith(join(downloads, "gateway")));
  const saved = await readFile(file, "utf8");
  assert.equal(saved.includes(credential), false);
  assert.deepEqual(JSON.parse(saved), {
    code: "upstream_protocol_error",
    message: error.message,
    details: { protocol_code: microsoftError.code, protocol_message: microsoftError.message, protocol_data: { ...microsoftError.data, "x-unfamiliar": { large: "x".repeat(8192), password: "[redacted]" } }, execution_outcome: "not_established" },
  });
});

test("a tool-returned error reaches the caller as its content blocks, unchanged except for redacted credentials, and is cut and saved complete when too large", async (t) => {
  const credential = "fixture-credential-value";
  const failure = { http_status: 400, error_code: "InvalidInput", error_text: `{"requestId":"00000000-0000-0000-0000-000000000000","password":"${credential}"}`, request_ids: { "x-ms-request-id": "00000000-0000-0000-0000-000000000000" } };
  const response = { isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code: "api_error_response", details: failure } }) }], structuredContent: { detail: { client_secret: credential, kept: true } } };
  const { result } = await upstreamGateway(t, response);
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text.includes(credential), false);
  assert.equal(result.content.length, 2);
  assert.deepEqual(JSON.parse(JSON.parse(result.content[0].text).error.details.error_text), { requestId: "00000000-0000-0000-0000-000000000000", password: "[redacted]" });
  assert.deepEqual(JSON.parse(result.content[1].text), { detail: { client_secret: "[redacted]", kept: true } });
  const large = { ...response, structuredContent: { ...response.structuredContent, large: "x".repeat(8192) } };
  const limits = { diagnostic_inline_bytes: 4096 };
  const shortened = await upstreamGateway(t, large, limits);
  assert.equal(shortened.result.isError, true);
  const notice = shortened.result.content.at(-1);
  const excerpt = shortened.result.content.slice(0, -1).map((block) => block.text).join("");
  const summary = (await configuration(t)).settings.gateway_limits.summary_chars;
  assert.equal(excerpt.length, summary);
  assert.ok(excerpt.startsWith(result.content[0].text.slice(0, summary)));
  assert.equal(JSON.stringify(shortened.result).includes(credential), false);
  const { diagnostic_truncated: truncated, diagnostic_file: file, next_step: nextStep } = JSON.parse(notice.text);
  assert.equal(truncated, true);
  assert.equal(typeof nextStep, "string");
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(JSON.stringify(saved).includes(credential), false);
  assert.equal(JSON.parse(saved.content[1].text).large.length, 8192);
  assert.equal(saved.tool, fixtureTool.name);
});

test("configuration assigns provenance", async (t) => {
  const base = await configuration(t);
  const learn = base.definitions.find((entry) => entry.resource === null);
  assert.ok(learn);
  const { source, ...raw } = learn;
  const added = { ...raw, id: "microsoft/user-docs" };
  const config = await configuration(t, { additional_servers: [added] });
  assert.equal(config.definitions.find((entry) => entry.id === added.id).source, "user");
  assert.equal(config.definitions.find((entry) => entry.id === learn.id).source, "shipped");
});

test("profile cannot manufacture shipped provenance", async (t) => {
  const base = await configuration(t);
  const learn = base.definitions.find((entry) => entry.resource === null);
  assert.ok(learn);
  await assert.rejects(configuration(t, { additional_servers: [{ ...learn, id: "microsoft/pretend-shipped", source: "shipped" }] }), { code: "configuration_invalid" });
});

test("profile cannot declare a catalog search tool on an added server", async (t) => {
  const base = await configuration(t);
  const learn = base.definitions.find((entry) => entry.resource === null);
  assert.ok(learn);
  await assert.rejects(configuration(t, { additional_servers: [{ ...learn, id: "microsoft/pretend-search", search_tool: { name: "search", dimensions_argument: "dimensions" } }] }), { code: "configuration_invalid" });
});

test("profile rejects origin, resource, and duplicate identity substitutions", async (t) => {
  const base = await configuration(t);
  const learn = base.definitions.find((entry) => entry.resource === null);
  assert.ok(learn);
  const { source, ...raw } = learn;
  await assert.rejects(configuration(t, { additional_servers: [{ ...raw, id: "microsoft/foreign", endpoint: "https://example.invalid/api/mcp" }] }), { code: "upstream_endpoint_refused" });
  await assert.rejects(configuration(t, { additional_servers: [{ ...raw, id: "microsoft/bad-resource", resource: "fabric" }] }), { code: "upstream_endpoint_refused" });
  await assert.rejects(configuration(t, { additional_servers: [raw] }), { code: "upstream_id_conflict" });
});

test("the gateway tool advertises the range the gateway enforces for every bounded input", async (t) => {
  const config = await configuration(t);
  const limits = config.settings.gateway_limits;
  const gateway = createGateway({ definitions: [], limits, upstream: { listTools: async () => [], callTool: async () => ({}), close: async () => {} } });
  const { tool } = await pair(t, (input) => gateway.execute(input));
  const schema = tool.inputSchema;
  assert.equal(Object.hasOwn(schema.properties, "tools"), false);
  const refused = async (request) => {
    try { await gateway.execute(request); return false; }
    catch (error) { assert.equal(error.code, "invalid_request", JSON.stringify(request)); return true; }
  };
  const probed = [];
  for (const [name, declared] of Object.entries(schema.properties)) {
    assert.notEqual(declared.type, "integer", `${name} is an integer the gateway takes no bounds for`);
    if (declared.type === "string" && declared.minLength !== undefined) {
      const request = { server_id: "synthetic/server", tool: "synthetic", arguments: {} };
      assert.equal(await refused({ ...request, [name]: "".padEnd(declared.minLength - 1, "x") }), true, `${name} shorter than its minimum`);
      probed.push(name);
    }
  }
  assert.deepEqual(probed, ["tool", "server_id"]);
});

test("spotultra_search advertises the dimensions schema it is given in place of the configured marker, and the gateway server is not created without the schema or the compaction", async (t) => {
  const config = await configuration(t);
  const configured = config.settings.tools.instructions.input_schema;
  assert.equal(configured.properties.dimensions, null);
  const { search } = await pair(t, async () => ({}));
  const context = { ...config.tool_schema.properties.context, ...configured.properties.context };
  assert.deepEqual(search.inputSchema, { ...configured, properties: { ...configured.properties, dimensions: dimensionsSchema, context } });
  assert.deepEqual([dimensionsSchema.minItems, dimensionsSchema.maxItems, dimensionsSchema.prefixItems.length, dimensionsSchema.items], [7, 7, 7, false]);
  const gateway = { execute: async () => ({}), operations: async () => ({}), search: async () => ({}), describe: async () => ({}) };
  const schemaMissing = { code: "configuration_invalid", message: "No hosted server publishes the input schema for the dimensions argument of its operations search." };
  const compactionMissing = { code: "configuration_invalid", message: "No hosted server publishes the compaction of its operations search replies." };
  assert.throws(() => createGatewayServer(config, gateway), schemaMissing);
  assert.throws(() => createGatewayServer(config, gateway, { compactSearch: apiOperationsServer.compactSearch }), schemaMissing);
  assert.throws(() => createGatewayServer(config, gateway, { dimensions_schema: dimensionsSchema }), compactionMissing);
});

test("spotultra_search sends operations mode to the gateway's operations search without its mode, and refuses other modes", async (t) => {
  const asked = [];
  const { client, search } = await pair(t, async () => ({}), async (input) => { asked.push(input); return { kind: "operation_search" }; });
  const call = async (input) => client.callTool({ name: search.name, arguments: input }, { toolDefinition: search });
  assert.deepEqual(search.inputSchema.required, ["mode"]);
  assert.deepEqual(search.inputSchema.properties.mode.enum, ["servers", "operations"]);
  const found = await call({ mode: "operations", method: "GET", path: "/v1/workspaces/{}/reports", limit: 5 });
  assert.equal(found.isError, undefined);
  assert.deepEqual(JSON.parse(found.content[0].text), { kind: "operation_search" });
  assert.deepEqual(asked, [{ method: "GET", path: "/v1/workspaces/{}/reports", limit: 5 }]);
  const unknownServer = JSON.parse((await call({ mode: "servers", server_id: "nobody/none" })).content[0].text);
  assert.equal(unknownServer.error.code, "server_unknown");
  const crossed = await call({ mode: "servers", server_id: "spotultra/api-operations", dimensions: ["refresh", "semantic model", "whole", null, "workspace", null, "user"] });
  assert.equal(crossed.isError, true);
  assert.equal(JSON.parse(crossed.content[0].text).error.details.field, "dimensions");
  assert.equal(asked.length, 1);
});

test("spotultra_search servers mode alone lists every server through the gateway's server listing, and with server_id reads instructions", async (t) => {
  const searched = [];
  const { client, search } = await pair(t, async () => ({}), async () => ({}), async (input) => { searched.push(input); return { kind: "search", servers: [] }; });
  const call = async (input) => client.callTool({ name: search.name, arguments: input }, { toolDefinition: search });
  for (const field of ["server", "detail_level"]) assert.equal(Object.hasOwn(search.inputSchema.properties, field), false, field);
  const listed = await call({ mode: "servers" });
  assert.equal(listed.isError, undefined);
  assert.deepEqual(JSON.parse(listed.content[0].text), { kind: "search", servers: [] });
  assert.deepEqual(searched, [{}]);
  const read = JSON.parse((await call({ mode: "servers", server_id: "spotultra/api-operations" })).content[0].text);
  assert.equal(read.server_id, "spotultra/api-operations");
  assert.equal(typeof read.instructions, "string");
  assert.equal(searched.length, 1);
});

const groupSource = { sources: [{ id: "power-bi/132", operation: "Groups_GetGroups", method: "GET", path: "/v1.0/myorg/groups", input: "path_parameters:groupId" }, { id: "power-bi/7", operation: "Tenants_GetTenant", method: "GET", path: "/v1.0/myorg/tenant", input: "path_parameters:tenantId", for: "power-bi/132" }] };
const exportFollows = { produced_for: [{ id: "power-bi/200", operation: "Reports_GetExportToFileStatusInGroup", method: "GET", path: "/v1.0/myorg/groups/{groupId}/reports/{reportId}/exports/{exportId}", input: "path_parameters:exportId" }] };
const fullDeprecated = {
  says: "Withheld deprecated operations.",
  operations: [
    {
      id: "power-bi/168", operation: "Datasets_GetGatewayDatasourcesInGroup", action: "get-bound-gateway-datasources", area: "dataset-gateways", method: "GET", path: "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/Default.GetBoundGatewayDatasources",
      deprecated: { retires_on: null, evidence: "Microsoft marks it deprecated.", replaced_by: [{ id: "power-bi/174", operation: "Datasets_GetDatasourcesInGroup", method: "GET", path: "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/datasources", description: "Lists the data sources of a dataset.", when: "for any dataset" }, { id: "power-bi/175", operation: "Datasets_GetDatasources", description: "Lists the data sources of a dataset by id." }], message: "power-bi/168 is deprecated. Use power-bi/174 instead." },
    },
    {
      id: "fabric/72", operation: "Things_ListWithdrawing", action: "list", area: "thing", method: "GET", path: "/v1/things/72",
      deprecated: { retires_on: "2027-03-31", evidence: "Microsoft will withdraw the feature.", no_replacement: { reason: "The feature is being withdrawn." }, message: "fabric/72 is deprecated. Nothing replaces it." },
    },
  ],
};
const betaSelector = { flag: "beta", value: "true" };

const chained = (id, action, area, method, path, operation, chain) => ({
  id, action, area, method, path, operation,
  description: `${operation} in ${area}`,
  summary: `${action} ${area}`,
  ...chain,
  deprecated: { retires_on: null },
});

const fullItems = () => [
  chained("power-bi/198", "list", "reports", "GET", "/v1.0/myorg/groups/{groupId}/reports", "Reports_GetReportsInGroup", { ...groupSource, ...exportFollows }),
  chained("fabric/41", "list", "workspaces", "GET", "/v1/workspaces", "Workspaces_ListWorkspaces", { ...groupSource, ...exportFollows, selector: betaSelector }),
  chained("power-bi/132", "list", "groups", "GET", "/v1.0/myorg/groups", "Groups_GetGroups", {}),
];

const seven = (action, resource = "workspace") => [action, resource, "whole", null, "tenant", null, "user"];
const workspaces = seven("list");
const echoed = { action: "list", resource: "workspace", part: "whole", parent: null, scope: "tenant", selection: null, access: "user" };
const fullReply = (items, page = {}) => ({
  kind: "operation_search",
  server_id: "spotultra/api-operations",
  tool: "operation_search",
  diagnostics: { elapsed_ms: 3, corpus: "fixture" },
  result: {
    dimensions: echoed,
    filters: {},
    total: 7,
    offset: 0,
    items,
    next_offset: 3,
    deprecated_matches: fullDeprecated,
    ...page,
  },
});

async function operationsPair(t, reply) {
  const asked = [];
  const { client, search } = await pair(t, async () => ({}), async (input) => { asked.push(input); return typeof reply === "function" ? reply(input) : structuredClone(reply); });
  const call = async (input) => client.callTool({ name: search.name, arguments: input }, { toolDefinition: search });
  return { asked, call, search };
}

test("spotultra_search applies the compaction it was given to the operations reply's result only when the request has dimensions and the result has items, and passes gateway errors, upstream failures and other results through", async (t) => {
  const given = [];
  const compactSearch = (result) => { given.push(result); return { compacted: result.total }; };
  const reply = fullReply(fullItems());
  const upstreamFailure = { kind: "operation_search", server_id: "spotultra/api-operations", tool: "operation_search", error: { code: "catalog_search_failed", message: "The search failed.", automatic_retry: false, details: { items: [{ id: "x", description: "kept" }] } } };
  const noItems = { kind: "operation_search", server_id: "spotultra/api-operations", tool: "operation_search", result: { dimensions: echoed, text: "plain answer", total: 0 } };
  const textResult = { kind: "operation_search", server_id: "spotultra/api-operations", tool: "operation_search", result: "plain text answer" };
  const others = { fails: upstreamFailure, plain: noItems, text: textResult };
  const { client, search } = await pair(t, async () => ({}), async (input) => {
    if (input.dimensions?.[0] === "refused") throw new GatewayError("invalid_request", "Invalid request: dimensions must be a list.", { field: "dimensions" });
    return structuredClone(others[input.dimensions?.[0]] ?? reply);
  }, undefined, compactSearch);
  const call = async (input) => client.callTool({ name: search.name, arguments: input }, { toolDefinition: search });
  const found = await call({ mode: "operations", dimensions: workspaces });
  assert.equal(found.isError, undefined);
  assert.deepEqual(JSON.parse(found.content[0].text), { ...reply, result: { compacted: reply.result.total } });
  assert.deepEqual(given, [reply.result]);
  const filtered = await call({ mode: "operations", method: "GET", path: "/v1.0/myorg/groups/{}/reports" });
  assert.equal(filtered.isError, undefined);
  assert.deepEqual(JSON.parse(filtered.content[0].text), reply);
  for (const [first, expected] of Object.entries(others)) {
    const passed = await call({ mode: "operations", dimensions: seven(first) });
    assert.equal(passed.isError, undefined, first);
    assert.deepEqual(JSON.parse(passed.content[0].text), expected, first);
  }
  const invalid = await call({ mode: "operations", dimensions: seven("refused") });
  assert.equal(invalid.isError, true);
  assert.equal(invalid.content[0].text, '{"error":{"code":"invalid_request","message":"Invalid request: dimensions must be a list.","details":{"field":"dimensions"}}}');
  assert.equal(given.length, 1);
});

const wrongShapes = [[...workspaces, "extra"], workspaces.slice(0, 6), { action: "list", resource: "workspace" }, ["list", 5, "whole", null, "tenant", null, "user"]];

test("the spotultra_search schema refuses a list of 8 or 6, a key-value object, a number in the list and text before the gateway, and forwards a valid list as given", async (t) => {
  const { asked, call, search } = await operationsPair(t, fullReply(fullItems()));
  assert.equal(search.inputSchema.properties.dimensions.prefixItems.length, workspaces.length);
  for (const dimensions of [...wrongShapes, [], "list workspaces"]) {
    const refused = await call({ mode: "operations", dimensions });
    assert.equal(refused.isError, true, JSON.stringify(dimensions));
    assert.match(refused.content[0].text, /dimensions/u);
  }
  assert.deepEqual(asked, []);
  const given = ["  list  ", "workspace", "whole", null, "tenant", null, "tenant admin"];
  const options = { method: "GET", offset: 3, limit: 6 };
  const reply = await call({ mode: "operations", dimensions: given, ...options });
  assert.notEqual(reply.isError, true);
  assert.deepEqual(asked, [{ dimensions: given, ...options }]);
});

test("invalid dimensions preserve independent errors, and dimensions are not accepted in servers mode", async (t) => {
  const { asked, call } = await operationsPair(t, fullReply(fullItems()));
  for (const dimensions of wrongShapes) {
    const result = await call({ mode: "operations", dimensions, limit: -1 });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /limit/u);
    assert.match(result.content[0].text, /dimensions/u);
  }
  const other = await call({ mode: "servers", dimensions: workspaces });
  assert.equal(other.isError, true);
  assert.equal(JSON.parse(other.content[0].text).error.details.field, "dimensions");
  assert.deepEqual(asked, []);
});

const liveSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: ["daxQueries"],
  properties: {
    daxQueries: { type: "array", description: "The DAX queries.", items: { type: "string" }, minItems: 1 },
    options: { type: "object", description: "How to run them.", required: ["format"], properties: { format: { type: "string", enum: ["json", "csv"], description: "The result format." }, rows: { type: "integer", minimum: 1 } } },
  },
};
const liveTools = [
  { name: "ExecuteQuery", description: "Runs DAX queries.", inputSchema: liveSchema, annotations: { readOnlyHint: true } },
  { name: "GetSchema", inputSchema: { type: "object", properties: {} } },
];
const liveParameters = (...rows) => ({ columns: ["name", "type", "required", "description"], rows });
const daxRow = ["daxQueries", "array", true, "The DAX queries."];
const optionRows = [["options", "object", false, "How to run them."], ["options.format", "string", true, "The result format."], ["options.rows", "integer", false, null]];
const optionSchemas = { "options.format": { enum: ["json", "csv"] }, "options.rows": { minimum: 1 } };

async function livePair(t, { tools = liveTools, failure } = {}) {
  const config = await configuration(t);
  const listed = [];
  const upstream = {
    async listTools(target) {
      listed.push(target.definition.id);
      if (failure !== undefined) throw failure;
      return structuredClone(tools);
    },
    async serverInstructions() { return "Live instructions."; },
    async callTool() { return {}; },
    async close() {},
  };
  const gateway = createGateway({ definitions: config.definitions, limits: config.settings.gateway_limits, upstream, diagnostics: createDiagnosticStore(config), directory: async () => [] });
  const server = createGatewayServer(config, gateway, searchParts);
  const client = new Client({ name: "gateway-live-search", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport, { timeout: 2000, maxTotalTimeout: 2000 });
  const [callTool, searchTool] = (await client.listTools()).tools;
  const reply = async (tool, input) => {
    const result = await client.callTool({ name: tool.name, arguments: input }, { toolDefinition: tool });
    const text = result.content[0].text;
    return { isError: result.isError === true, body: result.isError === true && !text.startsWith("{") ? text : JSON.parse(text) };
  };
  return { config, gateway, listed, searchTool, search: (input) => reply(searchTool, input), call: (input) => reply(callTool, input) };
}

const live = (fields) => ({ mode: "servers", source: "live", server_id: "microsoft/powerbi", ...fields });

test("spotultra_search advertises source as offline or live, and context with the schema spotultra_call takes and its own description", async (t) => {
  const { config, searchTool } = await livePair(t);
  const configured = config.settings.tools.instructions.input_schema.properties;
  assert.deepEqual(searchTool.inputSchema.properties.source.enum, ["offline", "live"]);
  assert.deepEqual(searchTool.inputSchema.properties.context, { ...config.tool_schema.properties.context, description: configured.context.description });
  assert.notEqual(configured.context.description, config.tool_schema.properties.context.description);
});

test("live on a server without context returns its live instructions and every tool as a table", async (t) => {
  const { search, listed } = await livePair(t);
  assert.deepEqual(await search(live()), { isError: false, body: {
    server_id: "microsoft/powerbi", source: "live", instructions: "Live instructions.",
    tools: { columns: ["name", "description"], rows: [["ExecuteQuery", "Runs DAX queries."], ["GetSchema", null]] },
  } });
  assert.deepEqual(listed, ["microsoft/powerbi"]);
});

test("live with a tool returns its description and every parameter, nested fields dotted, with enums and other schema detail kept by name", async (t) => {
  const { search } = await livePair(t);
  assert.deepEqual(await search(live({ tool: "executequery" })), { isError: false, body: {
    server_id: "microsoft/powerbi", source: "live", tool: "ExecuteQuery", description: "Runs DAX queries.",
    parameters: liveParameters(daxRow, ...optionRows),
    parameter_schemas: { daxQueries: { items: { type: "string" }, minItems: 1 }, ...optionSchemas },
    tool_schema: { $schema: liveSchema.$schema, additionalProperties: false },
  } });
  assert.deepEqual(await search(live({ tool: "GetSchema" })), { isError: false, body: { server_id: "microsoft/powerbi", source: "live", tool: "GetSchema", parameters: liveParameters() } });
});

test("live with parameter keeps only the parameters asked for and their nested fields", async (t) => {
  const { search } = await livePair(t);
  assert.deepEqual(await search(live({ tool: "ExecuteQuery", parameter: ["options"] })), { isError: false, body: {
    server_id: "microsoft/powerbi", source: "live", tool: "ExecuteQuery", parameters: liveParameters(...optionRows), parameter_schemas: optionSchemas,
  } });
});

test("live refuses an unknown tool with the server's live tool names and an unknown parameter with the tool's parameter names", async (t) => {
  const { search } = await livePair(t);
  const tool = await search(live({ tool: "DataAgent_Sales" }));
  assert.equal(tool.isError, true);
  assert.equal(tool.body.error.code, "tool_not_found");
  assert.deepEqual(tool.body.error.details, { tool: "DataAgent_Sales", tools: ["ExecuteQuery", "GetSchema"] });
  const parameter = await search(live({ tool: "ExecuteQuery", parameter: ["options", "format"] }));
  assert.equal(parameter.isError, true);
  assert.equal(parameter.body.error.code, "parameter_unknown");
  assert.deepEqual(parameter.body.error.details, { not_available: ["format"], available: ["daxQueries", "options"] });
});

test("live without server_id is refused and lists no server", async (t) => {
  const { search, listed } = await livePair(t);
  const refused = await search({ mode: "servers", source: "live" });
  assert.equal(refused.isError, true);
  assert.equal(refused.body.error.code, "invalid_request");
  assert.equal(refused.body.error.details.field, "server_id");
  assert.deepEqual(listed, []);
});

test("live on an item server without context is refused with the error spotultra_call gives, and with context lists that item's tools", async (t) => {
  const { config, search, call, listed } = await livePair(t);
  const item = config.definitions.find((definition) => definition.id === "microsoft/data-agent");
  const refused = await search({ mode: "servers", source: "live", server_id: item.id });
  assert.deepEqual(refused, await call({ server_id: item.id, tool: "DataAgent_Sales", arguments: {} }));
  assert.equal(refused.body.error.code, "context_required");
  assert.deepEqual(refused.body.error.details, { required_context: ["workspaceId", "itemId"] });
  assert.deepEqual(listed, []);
  const context = { workspaceId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", itemId: "11111111-2222-4333-8444-555555555555" };
  const found = await search({ mode: "servers", source: "live", server_id: item.id, context });
  assert.equal(found.isError, false);
  assert.equal(found.body.server_id, item.id);
  assert.deepEqual(listed, [item.id]);
});

test("offline is the default and unchanged: the same replies with or without source offline, context refused, and no server contacted", async (t) => {
  const { search, listed } = await livePair(t);
  for (const fields of [{}, { server_id: "spotultra/api-operations" }, { server_id: "spotultra/api-operations", tool: "operation_plan" }, { server_id: "spotultra/api-operations", tool: "operation_plan", parameter: ["answers"] }]) {
    const implicit = await search({ mode: "servers", ...fields });
    assert.equal(implicit.isError, false, JSON.stringify(fields));
    assert.deepEqual(await search({ mode: "servers", source: "offline", ...fields }), implicit, JSON.stringify(fields));
  }
  const context = await search({ mode: "servers", server_id: "spotultra/api-operations", context: { workspaceId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" } });
  assert.equal(context.isError, true);
  assert.equal(context.body.error.details.field, "context");
  assert.equal(context.body.error.details.accepted_fields.includes("context"), false);
  assert.deepEqual(listed, []);
});

test("a live parameter reply keeps the tool's root definitions, so a $ref parameter can be resolved", async (t) => {
  const definitions = { Options: { type: "object", properties: { depth: { type: "integer", enum: [1, 2] } } } };
  const referring = { name: "Summarize", description: "Summarizes text.", inputSchema: { type: "object", additionalProperties: false, $defs: definitions, properties: { options: { $ref: "#/$defs/Options", description: "How deep to go." }, text: { type: "string" } } } };
  const { search } = await livePair(t, { tools: [referring] });
  assert.deepEqual(await search(live({ tool: "Summarize", parameter: ["options"] })), { isError: false, body: {
    server_id: "microsoft/powerbi", source: "live", tool: "Summarize",
    parameters: liveParameters(["options", null, false, "How deep to go."]),
    parameter_schemas: { options: { $ref: "#/$defs/Options" } },
    tool_schema: { $defs: definitions },
  } });
  const whole = await search(live({ tool: "Summarize" }));
  assert.deepEqual(whole.body.tool_schema, { additionalProperties: false, $defs: definitions });
});

test("a source other than offline or live is refused naming the sources, and is matched without regard to case", async (t) => {
  const { config, gateway, search, listed } = await livePair(t);
  const schemaRefused = await search({ mode: "servers", source: "nearby", server_id: "microsoft/powerbi" });
  assert.equal(schemaRefused.isError, true);
  const handler = searchHandler(config, gateway, apiOperationsServer.compactSearch);
  await assert.rejects(handler({ mode: "servers", source: "nearby", server_id: "microsoft/powerbi" }), (error) => error.code === "invalid_request" && JSON.stringify(error.details) === JSON.stringify({ field: "source", sources: ["offline", "live"] }));
  assert.deepEqual(listed, []);
  assert.equal((await handler({ mode: "servers", source: "LIVE", server_id: "microsoft/powerbi" })).source, "live");
  assert.deepEqual(listed, ["microsoft/powerbi"]);
});

test("live parameter without tool is ignored, as offline does, and returns the server reply", async (t) => {
  const { search } = await livePair(t);
  assert.deepEqual(await search(live({ parameter: ["options"] })), await search(live()));
});

test("live reports a server that cannot list its tools as upstream_unavailable, without its private failure text", async (t) => {
  const { search, listed } = await livePair(t, { failure: new Error("synthetic-private-failure") });
  const refused = await search(live());
  assert.equal(refused.isError, true);
  assert.equal(refused.body.error.code, "upstream_unavailable");
  assert.equal(JSON.stringify(refused.body).includes("synthetic-private-failure"), false);
  assert.deepEqual(listed, ["microsoft/powerbi"]);
});
