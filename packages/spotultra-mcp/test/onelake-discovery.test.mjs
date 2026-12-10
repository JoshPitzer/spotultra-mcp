import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createGateway } from "@spotultra/gateway-core";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createEndpointDiscovery } from "../dist/composition/discovery.js";

const cli = new URL("../dist/cli.mjs", import.meta.url);
const workspace = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const item = "11111111-2222-4333-8444-555555555555";

async function configuration(t, profile) {
  const home = await mkdtemp(join(tmpdir(), "spotultra-onelake-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, "profile.json");
  if (profile) await writeFile(path, JSON.stringify(profile));
  return loadConfiguration(cli.href, { home, profile: path, auth_mode: "own-app" });
}

function onelake(config) {
  const definition = config.definitions.find((entry) => entry.id === "microsoft/onelake");
  assert.ok(definition);
  return definition;
}

function target(definition, itemId = item) {
  const context = { workspaceId: workspace, itemId };
  const endpoint = definition.endpoint.replace("{workspaceId}", workspace).replace("{itemId}", itemId);
  return { definition, context, endpoint, connection_key: `${definition.id}|${workspace}|${itemId}` };
}

function server(settings, overrides = {}) {
  return { name: settings.server, url: `https://westeurope-onelake.dfs.fabric.microsoft.com/v1.0/workspaces/${workspace}/items/${item}/mcp`, auth: { audience: settings.audience }, ...overrides };
}

function answer(settings, servers, id = item) {
  return { items: [{ id: id.toUpperCase(), engines: [{ name: "Other", mcpServers: [] }, { name: settings.engine, mcpServers: servers }] }] };
}

function discovery(t, config, body, status = 200) {
  const settings = config.settings.endpoint_discovery.onelake;
  const acquired = [];
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url: String(url), init });
    return new Response(JSON.stringify(typeof body === "function" ? body(settings) : body), { status });
  });
  const credentials = { acquire: async (resource) => { acquired.push(resource); return "fixture-token"; } };
  const resolver = createEndpointDiscovery({ settings: config.settings, credentials, connection_key: config.settings.authored_composition.connection_key });
  return { settings, acquired, requests, resolver };
}

test("the lookup picks the named OneLake server, keys the connection by its endpoint and caches it until forgotten", async (t) => {
  const config = await configuration(t);
  const definition = onelake(config);
  const { settings, acquired, requests, resolver } = discovery(t, config, (s) => answer(s, [{ name: "decoy", url: "https://onelake.dfs.fabric.microsoft.com/x", auth: { audience: s.audience } }, server(s)]));
  const original = target(definition);
  const resolved = await resolver.resolve(original);
  assert.equal(resolved.endpoint, server(settings).url);
  assert.notEqual(resolved.connection_key, original.connection_key);
  assert.ok(resolved.connection_key.includes(resolved.endpoint));
  assert.deepEqual(acquired, [definition.resource]);
  assert.equal(requests[0].url, settings.request.replace("{workspaceId}", workspace).replace("{itemId}", item));
  assert.equal(requests[0].init.headers.accept, settings.headers.accept);
  await resolver.resolve(original);
  assert.equal(requests.length, 1);
  resolver.forget(original);
  await resolver.resolve(original);
  assert.equal(requests.length, 2);
});

test("the lookup refuses an endpoint with the wrong audience, a lookalike host, another item or plain http", async (t) => {
  const config = await configuration(t);
  const definition = onelake(config);
  const settings = config.settings.endpoint_discovery.onelake;
  const other = "77777777-7777-4777-8777-777777777777";
  const bad = [
    { auth: { audience: "https://example.invalid/" } },
    { url: `https://westeurope-onelake.dfs.fabric.microsoft.com.example.invalid/v1.0/workspaces/${workspace}/items/${item}/mcp` },
    { url: `https://westeurope-onelake.dfs.fabric.microsoft.com/v1.0/workspaces/${workspace}/items/${other}/mcp` },
    { url: `http://westeurope-onelake.dfs.fabric.microsoft.com/v1.0/workspaces/${workspace}/items/${item}/mcp` },
    { url: `https://westeurope-onelake.dfs.fabric.microsoft.com/v1.0/workspaces/${workspace}/items/${item}/mcp?x=1` },
  ];
  for (const overrides of bad) {
    const { resolver } = discovery(t, config, answer(settings, [server(settings, overrides)]));
    await assert.rejects(resolver.resolve(target(definition)), { code: "upstream_discovery_refused" }, JSON.stringify(overrides));
    t.mock.restoreAll();
  }
});

test("the lookup reports no endpoint when the item offers no OneLake server, and the HTTP status when the lookup fails", async (t) => {
  const config = await configuration(t);
  const definition = onelake(config);
  const settings = config.settings.endpoint_discovery.onelake;
  const missing = discovery(t, config, answer(settings, [], "66666666-7777-4888-8999-aaaaaaaaaaaa"));
  await assert.rejects(missing.resolver.resolve(target(definition)), { code: "upstream_discovery_no_endpoint" });
  t.mock.restoreAll();
  const failed = discovery(t, config, {}, 404);
  await assert.rejects(failed.resolver.resolve(target(definition)), (error) => error.code === "upstream_discovery_failed" && error.message.includes("404"));
});

test("a server without discovery passes through without a lookup", async (t) => {
  const config = await configuration(t);
  const learn = config.definitions.find((entry) => entry.id === "microsoft/learn");
  const { requests, acquired, resolver } = discovery(t, config, {});
  const plain = { definition: learn, context: {}, endpoint: learn.endpoint, connection_key: learn.endpoint };
  assert.equal(await resolver.resolve(plain), plain);
  assert.equal(requests.length, 0);
  assert.equal(acquired.length, 0);
});

test("a profile server cannot name a discovery setting", async (t) => {
  const config = await configuration(t);
  const { source, ...raw } = onelake(config);
  await assert.rejects(configuration(t, { additional_servers: [{ ...raw, id: "microsoft/onelake-copy" }] }), { code: "upstream_definition_invalid" });
});

test("offline server search finds OneLake and Learn, lists every server by default and hints when nothing matches", async (t) => {
  const config = await configuration(t);
  const gateway = createGateway({ definitions: config.definitions, limits: config.settings.gateway_limits, upstream: { listTools: async () => [], callTool: async () => ({}), close: async () => {} } });
  const ids = (result) => result.items.map((entry) => entry.server_id);
  const lakehouse = ids(await gateway.execute({ mode: "search", query: "lakehouse" }));
  assert.ok(lakehouse.includes("microsoft/onelake"));
  assert.ok(lakehouse.includes("microsoft/warehouse"));
  assert.ok(ids(await gateway.execute({ mode: "search", query: "docs" })).includes("microsoft/learn"));
  const all = await gateway.execute({ mode: "search" });
  assert.ok(ids(all).includes("microsoft/learn"));
  assert.ok(ids(all).includes("microsoft/onelake"));
  assert.equal(Object.hasOwn(all, "next_offset"), false);
  assert.equal(all.hint, undefined);
  const empty = await gateway.execute({ mode: "search", query: "zzzz-no-such-server" });
  assert.equal(empty.items.length, 0);
  assert.equal(typeof empty.hint, "string");
});
