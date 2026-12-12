import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createGateway, GatewayError } from "@spotultra/gateway-core";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createGatewayServer } from "../dist/server/create-server.js";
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

async function pair(t, execute, operations = async () => ({}), search = async () => ({})) {
  const config = await configuration(t);
  const server = createGatewayServer(config, { execute, operations, search });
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

test("broker propagates upstream tool failure to top-level isError without changing its body", async (t) => {
  const body = { kind: "tool_result", result: { isError: true, content: [{ type: "text", text: "synthetic failure" }] } };
  const { client, tool } = await pair(t, async () => body);
  const result = await client.callTool({ name: tool.name, arguments: request() }, { toolDefinition: tool });
  assert.equal(result.isError, true);
  assert.deepEqual(JSON.parse(result.content[0].text), body);
});

test("broker propagates successful tool result with isError false", async (t) => {
  const body = { kind: "tool_result", result: { isError: false, content: [{ type: "text", text: "synthetic success" }] } };
  const { client, tool } = await pair(t, async () => body);
  const result = await client.callTool({ name: tool.name, arguments: request() }, { toolDefinition: tool });
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content[0].text), body);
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
  const server = createGatewayServer(config, gateway);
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
    automatic_retry: false,
    execution_outcome: "not_established",
  });
});

test("the broker delivers every row of a successful large upstream reply", async (t) => {
  const rows = Array.from({ length: 4500 }, (_, index) => ({ id: index, name: `Regional sales reporting workspace ${index}` }));
  assert.ok(Buffer.byteLength(JSON.stringify(rows)) > 256 * 1024);
  const response = { content: [{ type: "text", text: JSON.stringify({ rows }) }] };
  const { result, fixture } = await upstreamGateway(t, response);
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content[0].text).result.content, response.content);
  assert.equal(fixture.state.calls, 1);
});

test("the broker returns a complete report definition larger than eight MiB in a single tool call", async (t) => {
  const definition = { parts: [{ path: "StaticResources/image.png", payloadType: "InlineBase64", payload: Buffer.alloc(7 * 1024 * 1024, 1).toString("base64") }] };
  const text = JSON.stringify(definition);
  const { result, fixture } = await upstreamGateway(t, { content: [{ type: "text", text }] });
  assert.equal(result.isError, false);
  assert.ok(JSON.parse(result.content[0].text).result.content[0].text === text);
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
  assert.deepEqual(shortened, { protocol_code: microsoftError.code, protocol_message: microsoftError.message, automatic_retry: false, execution_outcome: "not_established", diagnostic_truncated: true });
  assert.equal(typeof nextStep, "string");
  assert.ok(file.startsWith(join(downloads, "gateway")));
  const saved = await readFile(file, "utf8");
  assert.equal(saved.includes(credential), false);
  assert.deepEqual(JSON.parse(saved), {
    code: "upstream_protocol_error",
    message: error.message,
    details: { protocol_code: microsoftError.code, protocol_message: microsoftError.message, protocol_data: { ...microsoftError.data, "x-unfamiliar": { large: "x".repeat(8192), password: "[redacted]" } }, automatic_retry: false, execution_outcome: "not_established" },
  });
});

test("a tool-returned error reaches the caller unchanged except for redacted credentials, and is saved complete when too large", async (t) => {
  const credential = "fixture-credential-value";
  const failure = { http_status: 400, error_code: "InvalidInput", error_text: `{"requestId":"00000000-0000-0000-0000-000000000000","password":"${credential}"}`, request_ids: { "x-ms-request-id": "00000000-0000-0000-0000-000000000000" } };
  const response = { isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code: "api_error_response", details: failure } }) }], structuredContent: { detail: { client_secret: credential, kept: true } } };
  const { result } = await upstreamGateway(t, response);
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text.includes(credential), false);
  const reply = JSON.parse(result.content[0].text);
  assert.deepEqual(reply.result.structuredContent, { detail: { client_secret: "[redacted]", kept: true } });
  assert.deepEqual(JSON.parse(JSON.parse(reply.result.content[0].text).error.details.error_text), { requestId: "00000000-0000-0000-0000-000000000000", password: "[redacted]" });
  const large = { ...response, structuredContent: { ...response.structuredContent, large: "x".repeat(8192) } };
  const shortened = await upstreamGateway(t, large, { diagnostic_inline_bytes: 4096 });
  assert.equal(shortened.result.isError, true);
  const { result: kept, diagnostic_truncated: truncated, diagnostic_file: file } = JSON.parse(shortened.result.content[0].text);
  assert.deepEqual(kept, { isError: true });
  assert.equal(truncated, true);
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(JSON.stringify(saved).includes(credential), false);
  assert.equal(saved.result.structuredContent.large.length, 8192);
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
  await assert.rejects(configuration(t, { additional_servers: [{ ...learn, id: "microsoft/pretend-search", search_tool: { name: "search", query_argument: "query" } }] }), { code: "configuration_invalid" });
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
  const crossed = await call({ mode: "servers", server_id: "spotultra/api-operations", query: "refresh" });
  assert.equal(crossed.isError, true);
  assert.equal(JSON.parse(crossed.content[0].text).error.details.field, "query");
  assert.equal(asked.length, 1);
});

test("spotultra_search servers mode alone lists every server through the gateway's server listing, and with server_id reads instructions", async (t) => {
  const searched = [];
  const { client, search } = await pair(t, async () => ({}), async () => ({}), async (input) => { searched.push(input); return { kind: "search", servers: [] }; });
  const call = async (input) => client.callTool({ name: search.name, arguments: input }, { toolDefinition: search });
  for (const field of ["server", "detail_level", "context"]) assert.equal(Object.hasOwn(search.inputSchema.properties, field), false, field);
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
const groupPairs = [["power-bi/132", "path_parameters:groupId"], ["power-bi/7", "path_parameters:tenantId", "power-bi/132"]];
const exportPairs = [["power-bi/200", "path_parameters:exportId"]];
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
const slimDeprecated = {
  deprecated_matches: {
    says: "Withheld deprecated operations.",
    operations: {
      columns: ["id", "method", "path", "replaced_by"],
      rows: [
        ["power-bi/168", "GET", "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/Default.GetBoundGatewayDatasources", [{ id: "power-bi/174", when: "for any dataset" }, "power-bi/175"]],
        ["fabric/72", "GET", "/v1/things/72", null],
      ],
    },
  },
};
const betaSelector = { flag: "beta", value: "true" };
const itemColumns = ["id", "operation", "method", "path", "sources"];
const sharedGroupList = { source_lists: { 1: groupPairs } };
const replacementNames = { "power-bi/174": ["Datasets_GetDatasourcesInGroup", "GET", "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/datasources"], "power-bi/175": "Datasets_GetDatasources" };
const groupNames = (groupsOnPage) => ({ "power-bi/132": groupsOnPage ? "Groups_GetGroups" : ["Groups_GetGroups", "GET", "/v1.0/myorg/groups"], "power-bi/7": ["Tenants_GetTenant", "GET", "/v1.0/myorg/tenant"] });
const exportNames = { "power-bi/200": ["Reports_GetExportToFileStatusInGroup", "GET", "/v1.0/myorg/groups/{groupId}/reports/{reportId}/exports/{exportId}"] };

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

const fullReply = (items, page = {}) => ({
  kind: "operation_search",
  server_id: "spotultra/api-operations",
  tool: "operation_search",
  diagnostics: { elapsed_ms: 3, corpus: "fixture" },
  result: {
    query: "list workspaces",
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
  return { asked, call };
}

test("spotultra_search operations with a query returns items as columns id, operation, method, path and sources with one row each, deprecated matches as a table too, links as id and input pairs, each distinct sources list, follower list, selector and linked operation once (with method and path when it isn't a row), and keeps everything else", async (t) => {
  const { asked, call } = await operationsPair(t, fullReply(fullItems()));
  const found = await call({ mode: "operations", query: "list workspaces" });
  assert.equal(found.isError, undefined);
  const expected = fullReply({
    columns: itemColumns,
    rows: [
      ["power-bi/198", "Reports_GetReportsInGroup", "GET", "/v1.0/myorg/groups/{groupId}/reports", 1],
      ["fabric/41", "Workspaces_ListWorkspaces", "GET", "/v1/workspaces", 1],
      ["power-bi/132", "Groups_GetGroups", "GET", "/v1.0/myorg/groups", null],
    ],
  }, { ...slimDeprecated, ...sharedGroupList, produced_for: { "power-bi/198": exportPairs, "fabric/41": exportPairs }, selectors: { "fabric/41": betaSelector }, linked_operations: { ...groupNames(true), ...exportNames, ...replacementNames } });
  assert.deepEqual(JSON.parse(found.content[0].text), expected);
  assert.deepEqual(asked, [{ query: "list workspaces" }]);
});

test("spotultra_search operations with a query, filters and paging applies the same item fields and keeps the page", async (t) => {
  const page = { query: "list", filters: { method: "GET", path: "/v1.0/myorg" }, total: 9, offset: 3, limit: 2, next_offset: 5 };
  const { asked, call } = await operationsPair(t, fullReply(fullItems().slice(0, 2), page));
  const input = { query: "list", method: "GET", path: "/v1.0/myorg", offset: 3, limit: 2 };
  const found = await call({ mode: "operations", ...input });
  assert.equal(found.isError, undefined);
  const expected = fullReply({
    columns: itemColumns,
    rows: [
      ["power-bi/198", "Reports_GetReportsInGroup", "GET", "/v1.0/myorg/groups/{groupId}/reports", 1],
      ["fabric/41", "Workspaces_ListWorkspaces", "GET", "/v1/workspaces", 1],
    ],
  }, { ...page, ...slimDeprecated, ...sharedGroupList, produced_for: { "power-bi/198": exportPairs, "fabric/41": exportPairs }, selectors: { "fabric/41": betaSelector }, linked_operations: { ...groupNames(false), ...exportNames, ...replacementNames } });
  assert.deepEqual(JSON.parse(found.content[0].text), expected);
  assert.deepEqual(asked, [input]);
});

test("spotultra_search operations with a query and no matches returns the reply unchanged", async (t) => {
  const empty = fullReply([], { total: 0, next_offset: null });
  delete empty.result.deprecated_matches;
  const { call } = await operationsPair(t, empty);
  const found = await call({ mode: "operations", query: "nothing matches this" });
  assert.equal(found.isError, undefined);
  assert.deepEqual(JSON.parse(found.content[0].text), empty);
});

test("spotultra_search operations without a query returns the full reply, chain metadata included", async (t) => {
  const { asked, call } = await operationsPair(t, fullReply(fullItems()));
  const filtered = await call({ mode: "operations", method: "GET", path: "/v1.0/myorg/groups/{}/reports" });
  assert.equal(filtered.isError, undefined);
  assert.deepEqual(JSON.parse(filtered.content[0].text), fullReply(fullItems()));
  const paged = await call({ mode: "operations", limit: 3 });
  assert.equal(paged.isError, undefined);
  assert.deepEqual(JSON.parse(paged.content[0].text), fullReply(fullItems()));
  assert.deepEqual(asked, [{ method: "GET", path: "/v1.0/myorg/groups/{}/reports" }, { limit: 3 }]);
});

test("spotultra_search operations with a query passes gateway errors, upstream failures and replies without items through unchanged", async (t) => {
  const upstreamFailure = { kind: "operation_search", server_id: "spotultra/api-operations", tool: "operation_search", error: { code: "catalog_search_failed", message: "The search failed.", automatic_retry: false, details: { items: [{ id: "x", description: "kept" }] } } };
  const noItems = { kind: "operation_search", server_id: "spotultra/api-operations", tool: "operation_search", result: { query: "list", text: "plain answer", total: 0 } };
  const textResult = { kind: "operation_search", server_id: "spotultra/api-operations", tool: "operation_search", result: "plain text answer" };
  const { call } = await operationsPair(t, (input) => {
    if (input.query === "refused") throw new GatewayError("invalid_request", "Invalid request: query must be non-empty text.", { field: "query" });
    const replies = { fails: upstreamFailure, text: textResult, list: noItems };
    return structuredClone(replies[input.query]);
  });
  const invalid = await call({ mode: "operations", query: "refused" });
  assert.equal(invalid.isError, true);
  assert.equal(invalid.content[0].text, '{"error":{"code":"invalid_request","message":"Invalid request: query must be non-empty text.","details":{"field":"query"}}}');
  const failed = await call({ mode: "operations", query: "fails" });
  assert.equal(failed.isError, undefined);
  assert.deepEqual(JSON.parse(failed.content[0].text), upstreamFailure);
  const plain = await call({ mode: "operations", query: "list" });
  assert.deepEqual(JSON.parse(plain.content[0].text), noItems);
  const text = await call({ mode: "operations", query: "text" });
  assert.deepEqual(JSON.parse(text.content[0].text), textResult);
  const servers = await call({ mode: "servers", server_id: "spotultra/api-operations" });
  assert.equal(JSON.parse(servers.content[0].text).server_id, "spotultra/api-operations");
});

test("spotultra_search operations with a query gives a missing item field null in its row", async (t) => {
  const { call } = await operationsPair(t, fullReply([{ id: "fabric/2", description: "dropped" }]));
  const found = await call({ mode: "operations", query: "list workspaces" });
  const expected = fullReply({ columns: itemColumns, rows: [["fabric/2", null, null, null, null]] }, { ...slimDeprecated, linked_operations: replacementNames });
  assert.deepEqual(JSON.parse(found.content[0].text), expected);
});

test("spotultra_search operations with a query keeps a list of items when some are not objects, and links that carry no name, omitting keys an item lacks", async (t) => {
  const items = ["power-bi/1", null, { id: "fabric/2", action: "list", description: "dropped", sources: [{ id: "fabric/3", input: "path_parameters:unnamedId" }, "fabric/4", { id: "fabric/5", input: "path_parameters:otherId", note: "kept" }] }, chained("power-bi/198", "list", "reports", "GET", "/v1.0/myorg/groups/{groupId}/reports", "Reports_GetReportsInGroup", groupSource)];
  const { call } = await operationsPair(t, fullReply(items));
  const found = await call({ mode: "operations", query: "list workspaces" });
  const expected = fullReply(
    ["power-bi/1", null, { id: "fabric/2", sources: 1 }, { id: "power-bi/198", operation: "Reports_GetReportsInGroup", method: "GET", path: "/v1.0/myorg/groups/{groupId}/reports", sources: 2 }],
    { ...slimDeprecated, source_lists: { 1: [["fabric/3", "path_parameters:unnamedId"], "fabric/4", { id: "fabric/5", input: "path_parameters:otherId", note: "kept" }], 2: groupPairs }, linked_operations: { ...groupNames(false), ...replacementNames } },
  );
  assert.deepEqual(JSON.parse(found.content[0].text), expected);
});

test("spotultra_search operations with a structured query object compacts the reply like a text query and passes the object on unchanged", async (t) => {
  const { asked, call } = await operationsPair(t, fullReply(fullItems()));
  const intent = { action: "list", resource: "workspaces", scope: "tenant" };
  const structured = await call({ mode: "operations", query: intent });
  const text = await call({ mode: "operations", query: "list workspaces" });
  assert.equal(structured.isError, undefined);
  assert.deepEqual(JSON.parse(structured.content[0].text), JSON.parse(text.content[0].text));
  assert.deepEqual(asked, [{ query: intent }, { query: "list workspaces" }]);
  const refused = await call({ mode: "operations", query: { action: "list", verb: "x" } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /query has no field verb\. Its fields are action, resource, scope\./u);
  const empty = await call({ mode: "operations", query: { resource: "the", scope: "tenant" } });
  assert.equal(empty.isError, true);
  assert.match(empty.content[0].text, /needs an action or resource with at least one meaningful word/u);
  const wrongType = await call({ mode: "operations", query: 5 });
  assert.equal(wrongType.isError, true);
  assert.match(wrongType.content[0].text, /query must be text, or an object/u);
  assert.equal(asked.length, 2);
});

test("spotultra_search forwards normalized JSON to the gateway for native and encoded intent and preserves keyword text", async (t) => {
  const { asked, call } = await operationsPair(t, fullReply(fullItems()));
  const intent = { action: "  list  ", resource: " reports ", scope: "   " };
  const normalized = { action: "list", resource: "reports" };
  const options = { method: "GET", offset: 3, limit: 6 };
  for (const query of [intent, "  " + JSON.stringify(intent), { ...intent, scope: "the" }]) {
    const reply = await call({ mode: "operations", query, ...options });
    assert.notEqual(reply.isError, true);
    assert.deepEqual(asked.at(-1), { ...options, query: normalized });
  }
  const keyword = "  list reports  ";
  await call({ mode: "operations", query: keyword });
  assert.deepEqual(asked.at(-1), { query: keyword });
  const long = { resource: "report ".repeat(50).trim() };
  await call({ mode: "operations", query: JSON.stringify(long) });
  assert.deepEqual(asked.at(-1), { query: long });
  for (const query of [{ action: "list", verb: "x" }, JSON.stringify({ action: "list", verb: "x" })]) {
    const reply = await call({ mode: "operations", query });
    assert.equal(reply.isError, true);
    assert.match(reply.content[0].text, /query has no field verb/u);
  }
  assert.equal(asked.length, 5);
});

test("invalid queries preserve independent errors and do not run operation corrections in servers mode", async (t) => {
  const { asked, call } = await operationsPair(t, fullReply(fullItems()));
  for (const query of [{ action: "list", verb: "x" }, { action: "the" }, " "]) {
    const result = await call({ mode: "operations", query, limit: -1 });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /limit/u);
    assert.match(result.content[0].text, /query has no field verb|meaningful word|must not be blank/u);
  }
  const other = await call({ mode: "servers", query: { action: "the" } });
  assert.equal(other.isError, true);
  assert.doesNotMatch(other.content[0].text, /meaningful word/u);
  assert.deepEqual(asked, []);
});
