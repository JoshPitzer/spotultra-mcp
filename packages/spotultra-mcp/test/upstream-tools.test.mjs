import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpHandler, fromJsonSchema, McpServer, Server } from "@modelcontextprotocol/server";
import { createGateway, GatewayError } from "@spotultra/gateway-core";
import * as authenticationModule from "@spotultra/authentication";
import * as apiOperations from "@spotultra/server-api-operations";
import { createUpstreamTools } from "../dist/composition/upstream-tools.js";
import { createUpstreamProvider } from "@spotultra/upstream-mcp";
import { waitFor } from "./upstream-http-fixture.mjs";

const bounded = { timeout: 20000 };
const identity = { tenant_id: "00000000-0000-4000-8000-0000000000aa", account_id: "tester" };
const real = apiOperations.apiOperationsServer;
let given;

function relayServer(port) {
  const server = new McpServer({ name: "relay-fixture", version: "0.0.0" });
  server.registerTool("relay", {
    description: "Passes one call to the port",
    inputSchema: fromJsonSchema({ type: "object", properties: { server: { type: "string" }, tool: { type: "string" }, value: { type: "string" } }, required: ["server", "tool", "value"], additionalProperties: false }),
  }, async ({ server: id, tool, value }, context) => ({ content: [{ type: "text", text: JSON.stringify(await port.call({ server: id, tool, arguments: { value } }, context.mcpReq.signal)) }] }));
  return server;
}

mock.module("@spotultra/authentication", { namedExports: { ...authenticationModule, createAuthentication: () => ({
  status: async () => ({}), context: async () => identity, acquire: async () => "test-token", granted: async () => undefined, optional: async () => ({}),
}) } });
mock.module("@spotultra/server-api-operations", { namedExports: { ...apiOperations, apiOperationsServer: {
  ...real,
  takes: { ...real.takes, upstream_tools: true },
  async start(input) {
    given = input;
    return { createServer: () => relayServer(input.upstream_tools), close: async () => {} };
  },
} } });
const { loadConfiguration } = await import("../dist/configuration/load.js");
const { createApplication } = await import("../dist/composition/application.js");

async function fixture(t, call) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spotultra-upstream-tools-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const corpus = join(root, "corpus");
  await mkdir(corpus);
  await writeFile(join(corpus, "index.json"), "{}");
  const configuration = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, { home: join(root, "state"), data_home: join(root, "spotultra-data"), profile: join(root, "profile.json"), corpus_root: corpus });
  await mkdir(configuration.data_home);
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "microsoft-fixture", version: "0.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", () => ({ tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object", properties: { value: { type: "string" } } } }] }));
    server.setRequestHandler("tools/call", (request) => call(request.params.arguments.value));
    return server;
  }, { keepAliveMs: 0 });
  t.after(() => handler.close());
  const signals = [];
  const network = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (request, init) => {
    if (new URL(String(request)).protocol === "http:") return network(request, init);
    const { dispatcher: _dispatcher, ...options } = init;
    if (typeof init.body === "string" && JSON.parse(init.body).method === "tools/call") signals.push(init.signal);
    return handler.fetch(new Request(String(request), options));
  });
  const application = await createApplication({ ...configuration, settings: { ...configuration.settings, direct_host: { ...configuration.settings.direct_host, servers: [] } } }, async () => configuration);
  t.after(() => application.close());
  const id = configuration.settings.authored_servers["api-operations"].id;
  const microsoft = configuration.definitions.find((entry) => entry.context.length === 0 && entry.discovery === undefined).id;
  const relay = async (value, { server = microsoft, tool = "echo", signal } = {}) => {
    const reply = await application.gateway.execute({ server_id: id, tool: "relay", arguments: { server, tool, value } }, signal);
    assert.equal(reply.isError, false, JSON.stringify(reply));
    return JSON.parse(reply.content[0].text);
  };
  return { configuration, id, microsoft, relay, signals };
}

const text = (value) => ({ content: [{ type: "text", text: value }] });

test("a server that takes upstream tools reaches a Microsoft server and never an authored one", bounded, async (t) => {
  const { relay, configuration, id, signals } = await fixture(t, async (value) => value === "bad" ? { ...text("refused"), isError: true } : text(value));
  assert.deepEqual(await relay("one"), { state: "answered", is_error: false, content: [{ type: "text", text: "one" }] });
  assert.deepEqual(await relay("bad"), { state: "answered", is_error: true, content: [{ type: "text", text: "refused" }] });
  assert.equal(typeof given.upstream_tools.call, "function");
  assert.equal(signals.length, 2);
  for (const server of [id, configuration.settings.authored_servers.cli.id]) {
    const refused = await relay("one", { server, tool: "relay" });
    assert.deepEqual([refused.state, refused.sent, refused.code], ["failed", false, "server_not_found"]);
  }
  const missing = await relay("one", { tool: "absent" });
  assert.deepEqual([missing.state, missing.sent, missing.code], ["failed", false, "tool_not_found"]);
  assert.equal(signals.length, 2);
});

test("more calls at once than one pool admits all finish, since each holds a private slot while it waits for a Microsoft one", bounded, async (t) => {
  let active = 0;
  let most = 0;
  const { relay, configuration } = await fixture(t, async (value) => {
    active += 1;
    most = Math.max(most, active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    active -= 1;
    return text(value);
  });
  const limit = configuration.settings.upstream_limits.max_concurrent_requests;
  const values = Array.from({ length: limit * 3 }, (_, index) => String(index));
  const replies = await Promise.all(values.map((value) => relay(value)));
  assert.deepEqual(replies.map((reply) => reply.content[0].text), values);
  assert.ok(most >= 1 && most <= limit, String(most));
});

test("cancelling the outer call aborts the Microsoft request it is waiting for", bounded, async (t) => {
  const { relay, signals } = await fixture(t, () => new Promise(() => {}));
  const controller = new AbortController();
  const outcome = relay("one", { signal: controller.signal }).then(() => assert.fail("expected a cancellation"), (error) => error);
  await waitFor(() => signals.length === 1, "the Microsoft request was not sent", 10000);
  assert.equal(signals[0].aborted, false);
  controller.abort();
  assert.ok(await outcome instanceof GatewayError);
  await waitFor(() => signals[0].aborted, "the Microsoft request was not aborted", 5000);
});

test("calls cancelled while they wait for a place count as not sent, and those under way as sent", bounded, async (t) => {
  const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
  let reached = 0;
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "microsoft-fixture", version: "0.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", () => ({ tools: [{ name: "echo", inputSchema: { type: "object" } }] }));
    server.setRequestHandler("tools/call", () => { reached += 1; return new Promise(() => {}); });
    return server;
  }, { keepAliveMs: 0 });
  t.after(() => handler.close());
  t.mock.method(globalThis, "fetch", (request, { dispatcher: _dispatcher, ...options }) => handler.fetch(new Request(String(request), options)));
  const definition = { id: "vendor/one", kind: "microsoft", name: "One", description: "", endpoint: "https://example.test/mcp", resource: null, context: [], keywords: [], requirements: [] };
  const upstream = createUpstreamProvider({ identity: { name: "test", version: "0.0.0" }, credentials: { acquire: async () => "token" }, limits: settings.upstream_limits, transport: settings.upstream_transport, allowed_origins: ["https://example.test"], allowed_loopback_hosts: [] });
  t.after(() => upstream.close());
  const listed = { ...upstream, listTools: async () => [{ name: "echo", inputSchema: { type: "object" } }] };
  const tools = createUpstreamTools(createGateway({ definitions: [definition], limits: settings.gateway_limits, upstream: listed, diagnostics: { save: async () => "file" } }));
  const places = settings.upstream_limits.max_concurrent_requests;
  const controller = new AbortController();
  const calls = Array.from({ length: places + 2 }, () => tools.call({ server: definition.id, tool: "echo", arguments: {} }, controller.signal));
  await waitFor(() => reached === places, "the calls did not reach the server", 10000);
  controller.abort();
  const replies = await Promise.all(calls);
  assert.deepEqual(replies.map(({ sent }) => sent), [...Array(places).fill(true), false, false]);
  assert.equal(replies.at(-1).details.execution_outcome, "not_started");
});

test("a failure counts as sent exactly when the call was attempted", async () => {
  const definition = { id: "vendor/one", kind: "microsoft", name: "One", description: "", endpoint: "https://example.test/mcp", resource: null, context: [], keywords: [], requirements: [] };
  const tool = { name: "echo", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false } };
  const outcome = async (upstream, { input = { value: "one" }, signal, server = definition.id } = {}) => createUpstreamTools(createGateway({
    definitions: [definition], limits: { diagnostic_inline_bytes: 4096, json_max_depth: 16, summary_chars: 256 }, diagnostics: { save: async () => "file" },
    upstream: { listTools: async () => [tool], callTool: async () => text("ok"), close: async () => {}, ...upstream },
  })).call({ server, tool: "echo", arguments: input }, signal);
  const facts = async (...args) => { const { state, sent, code } = await outcome(...args); return [state, sent, code]; };
  assert.deepEqual(await outcome({}), { state: "answered", is_error: false, content: [{ type: "text", text: "ok" }] });
  assert.deepEqual(await facts({ callTool: async () => { throw new GatewayError("vendor_failed", "Failed", { status: 503 }); } }), ["failed", true, "vendor_failed"]);
  assert.deepEqual(await facts({ callTool: async () => { throw new Error("socket closed"); } }), ["failed", true, "upstream_unavailable"]);
  const during = new AbortController();
  assert.deepEqual(await facts({ callTool: async () => { during.abort(); return text("ok"); } }, { signal: during.signal }), ["failed", true, "request_cancelled"]);
  assert.deepEqual(await facts({ listTools: async () => { throw new GatewayError("vendor_failed", "Failed", { status: 503 }); } }), ["failed", false, "vendor_failed"]);
  assert.deepEqual(await facts({}, { input: {} }), ["failed", false, "arguments_invalid"]);
  assert.deepEqual(await facts({}, { server: "vendor/two" }), ["failed", false, "server_not_found"]);
  assert.deepEqual(await facts({}, { signal: AbortSignal.abort() }), ["failed", false, "request_cancelled"]);
  const kept = await outcome({ callTool: async () => { throw new GatewayError("vendor_failed", "Failed", { status: 503 }); } });
  assert.equal(kept.details.status, 503);
});
