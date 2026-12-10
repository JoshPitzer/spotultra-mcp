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

async function pair(t, execute) {
  const config = await configuration(t);
  const server = createGatewayServer(config, { execute });
  const client = new Client({ name: "gateway-regression", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport, { timeout: 2000, maxTotalTimeout: 2000 });
  const tools = await client.listTools();
  assert.deepEqual(tools.tools.map((tool) => tool.name), [config.settings.tool.name, config.settings.tools.instructions.name]);
  return { client, tool: tools.tools[0] };
}

function request() {
  return { mode: "call", server_id: "microsoft/test", tool: "synthetic", schema_sha256: "0".repeat(64), arguments: {} };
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
    if (input.query === "typed") throw new GatewayError("synthetic_error", "Safe error", { safe: true });
    throw new Error("synthetic-private-diagnostic");
  });
  const typed = await client.callTool({ name: tool.name, arguments: { mode: "search", query: "typed" } }, { toolDefinition: tool });
  assert.equal(typed.isError, true);
  assert.equal(typed.content[0].type, "text");
  assert.equal(typed.content[0].text, '{"error":{"code":"synthetic_error","message":"Safe error","details":{"safe":true}}}');
  const unknown = await client.callTool({ name: tool.name, arguments: { mode: "search" } }, { toolDefinition: tool });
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
  const call = async (input) => JSON.parse((await client.callTool({ name: gatewayTool.name, arguments: input }, { toolDefinition: gatewayTool })).content[0].text);
  const found = await call({ mode: "search", server: definition.id, tool: fixtureTool.name, detail_level: "full" });
  const described = found.servers[0].tools.find((entry) => entry.tool === fixtureTool.name);
  const result = await client.callTool({ name: gatewayTool.name, arguments: { mode: "call", server_id: definition.id, tool: fixtureTool.name, schema_sha256: described.schema_sha256, arguments: {} } }, { toolDefinition: gatewayTool });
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

test("configuration assigns provenance, and a server that cannot be listed still shows it", async (t) => {
  const base = await configuration(t);
  const learn = base.definitions.find((entry) => entry.resource === null);
  assert.ok(learn);
  const { source, ...raw } = learn;
  const added = { ...raw, id: "microsoft/user-docs" };
  const config = await configuration(t, { additional_servers: [added] });
  assert.equal(config.definitions.find((entry) => entry.id === added.id).source, "user");
  assert.equal(config.definitions.find((entry) => entry.id === learn.id).source, "shipped");
  let calls = 0;
  const gateway = createGateway({ definitions: config.definitions, limits: config.settings.gateway_limits, upstream: {
    listTools: async () => { calls += 1; throw new Error("unexpected upstream request"); },
    callTool: async () => { calls += 1; throw new Error("unexpected upstream request"); },
    close: async () => {},
  } });
  const result = await gateway.execute({ mode: "search", server: added.id, detail_level: "summary" });
  assert.deepEqual(result.servers.map((entry) => [entry.server_id, entry.source, entry.error.code]), [[added.id, "user", "upstream_unavailable"]]);
  assert.equal(calls, 1);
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
  assert.equal(["offset", "limit"].some((name) => schema.properties[name].maximum !== undefined), false);
  assert.equal(Object.hasOwn(schema.properties, "tools"), false);
  const refused = async (request) => {
    try { await gateway.execute(request); return false; }
    catch (error) { assert.equal(error.code, "invalid_request", JSON.stringify(request)); return true; }
  };
  const probed = [];
  for (const [name, declared] of Object.entries(schema.properties)) {
    if (declared.type === "integer") {
      assert.ok(Number.isSafeInteger(declared.minimum), `${name} states its minimum`);
      assert.equal(await refused({ mode: "search", [name]: declared.minimum - 1 }), true, `${name} below its minimum`);
      assert.equal(await refused({ mode: "search", [name]: declared.minimum }), false, `${name} at its minimum`);
      assert.equal(await refused({ mode: "search", [name]: declared.maximum ?? Number.MAX_SAFE_INTEGER }), false, `${name} at its maximum`);
      if (declared.maximum !== undefined) assert.equal(await refused({ mode: "search", [name]: declared.maximum + 1 }), true, `${name} above its maximum`);
      probed.push(name);
    }
    if (declared.type === "string" && declared.minLength !== undefined) {
      const request = ["query", "path", "domain", "method"].includes(name) ? { mode: "operations" } : name === "server_id" ? { mode: "call", tool: "synthetic", arguments: {} } : { mode: "search" };
      assert.equal(await refused({ ...request, [name]: "".padEnd(declared.minLength - 1, "x") }), true, `${name} shorter than its minimum`);
      probed.push(name);
    }
  }
  assert.deepEqual(probed, ["server", "tool", "query", "path", "domain", "method", "server_id", "offset", "limit"]);
});
