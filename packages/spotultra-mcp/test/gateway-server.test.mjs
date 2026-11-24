import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createGateway, GatewayError } from "@spotultra/gateway-core";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createGatewayServer } from "../dist/server/create-server.js";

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
  assert.deepEqual(JSON.parse(typed.content[0].text), { error: { code: "synthetic_error", message: "Safe error", details: { safe: true } } });
  const unknown = await client.callTool({ name: tool.name, arguments: { mode: "search" } }, { toolDefinition: tool });
  assert.equal(unknown.isError, true);
  assert.equal(JSON.stringify(unknown).includes("synthetic-private-diagnostic"), false);
});

test("configuration assigns provenance and offline search does not call an upstream", async (t) => {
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
  const result = await gateway.execute({ mode: "search", query: added.id });
  assert.equal(result.items[0].source, "user");
  assert.equal(calls, 0);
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

test("the gateway tool advertises the range the gateway enforces for every bounded input, with its limit taken from the gateway limits", async (t) => {
  const config = await configuration(t);
  const limits = config.settings.gateway_limits;
  const gateway = createGateway({ definitions: [], limits, upstream: { listTools: async () => [], callTool: async () => ({}), close: async () => {} } });
  const { tool } = await pair(t, (input) => gateway.execute(input));
  const schema = tool.inputSchema;
  assert.ok(!JSON.stringify(schema).includes(config.settings.tool.limit_reference));
  assert.equal(schema.properties.limit.maximum, limits.max_page_size);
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
      assert.equal(await refused({ mode: "describe", server_id: "microsoft/test", tool: "synthetic", [name]: "".padEnd(declared.minLength - 1, "x") }), true, `${name} shorter than its minimum`);
      probed.push(name);
    }
  }
  assert.deepEqual(probed, ["server_id", "tool", "offset", "limit"]);
});
