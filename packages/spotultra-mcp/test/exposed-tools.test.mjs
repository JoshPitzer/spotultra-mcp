import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import * as authenticationModule from "@spotultra/authentication";
import { queryServer } from "@spotultra/server-query";

const bounded = { timeout: 60000 };
const corpus = process.env.SPOTULTRA_TEST_CORPUS_ROOT ?? fileURLToPath(new URL("../../../../spotultra-corpus", import.meta.url));
const identity = { tenant_id: "00000000-0000-4000-8000-0000000000aa", account_id: "tester" };
const statement = { language: "sql", workspace: "22222222-2222-4222-8222-222222222222", resource: "33333333-3333-4333-8333-333333333333", query: "SELECT Region FROM dbo.Sales" };

mock.module("@spotultra/authentication", { namedExports: { ...authenticationModule, createAuthentication: () => ({
  status: async () => ({}), context: async () => identity, acquire: async () => "test-token", granted: async () => undefined, optional: async () => ({}),
}) } });
const { loadConfiguration } = await import("../dist/configuration/load.js");
const { createApplication } = await import("../dist/composition/application.js");
const { createGatewayServer } = await import("../dist/server/create-server.js");

async function connected(t, { profile = {}, call = () => assert.fail("nothing should be sent") } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spotultra-exposed-tools-")));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "profile.json"), JSON.stringify(profile));
  const configuration = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, { home: join(root, "state"), data_home: join(root, "spotultra-data"), profile: join(root, "profile.json"), corpus_root: corpus });
  await mkdir(join(configuration.data_home, configuration.settings.data.downloads_directory), { recursive: true });
  const sent = [];
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "microsoft-fixture", version: "0.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", () => ({ tools: [{ name: "execute_query", description: "SQL", inputSchema: { type: "object", properties: { workspaceId: { type: "string" }, itemId: { type: "string" }, query: { type: "string" } }, additionalProperties: false } }] }));
    server.setRequestHandler("tools/call", (request) => { sent.push(request.params); return call(request.params); });
    return server;
  }, { keepAliveMs: 0 });
  cleanup.defer(() => handler.close());
  const network = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (request, init) => {
    if (new URL(String(request)).protocol === "http:") return network(request, init);
    const { dispatcher: _dispatcher, ...options } = init;
    const reply = await handler.fetch(new Request(String(request), options));
    if (typeof init.body === "string" && JSON.parse(init.body).method === "tools/call" && call.lost) throw new TypeError("fetch failed");
    return reply;
  });
  const application = await createApplication({ ...configuration, settings: { ...configuration.settings, direct_host: { ...configuration.settings.direct_host, servers: [] } } }, async () => configuration);
  const server = createGatewayServer(configuration, application.gateway, { instructions: application.instructions, dimensions_schema: application.dimensions_schema, compactSearch: application.compactSearch, exposed_tools: application.exposed_tools, status: application.status });
  const client = new Client({ name: "exposed-tools", version: "0.0.0" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await server.connect(far);
  await client.connect(near);
  cleanup.defer(async () => { await Promise.allSettled([client.close(), server.close()]); await application.close(); });
  const { tools } = await client.listTools();
  const ask = async (args) => {
    const { isError, content } = await client.callTool({ name: configuration.settings.authored_servers.query.exposed_as, arguments: args });
    return { isError, reply: JSON.parse(content[0].text) };
  };
  return { configuration, client, tools, ask, sent };
}

test("spotultra_query is the query package's own definition and forwards to its server, which reaches Microsoft's", bounded, async (t) => {
  const text = `Region\n${Array.from({ length: 150 }, (_, index) => `R${index}`).join("\n")}\n`;
  const { tools, ask, sent } = await connected(t, { call: () => ({ content: [{ type: "resource", resource: { uri: "fabric://result.csv", text } }, { type: "text", text: "Query returned 150 rows." }] }) });
  const listed = tools.find((tool) => tool.name === "spotultra_query");
  const { description, input_schema: schema, annotations } = queryServer.exposed_tool;
  assert.deepEqual([listed.description, listed.inputSchema, listed.annotations], [description, schema, annotations]);
  const first = await ask(statement);
  assert.equal(first.isError, false, JSON.stringify(first.reply));
  assert.deepEqual([first.reply.total, first.reply.rows.length, first.reply.next_offset], [150, 100, 100]);
  const next = await ask({ result: first.reply.result, offset: first.reply.next_offset });
  assert.deepEqual([next.reply.rows.length, next.reply.rows[0]], [50, ["R100"]]);
  assert.deepEqual(sent.map(({ name, arguments: input }) => [name, input]), [["execute_query", { workspaceId: statement.workspace, itemId: statement.resource, query: statement.query }]]);
});

test("a rejected statement and one whose reply was lost arrive as different errors, and the lost one is sent once", bounded, async (t) => {
  const call = () => ({ isError: true, content: [{ type: "text", text: "Error -32002: Invalid column name 'x'." }] });
  const { ask, sent } = await connected(t, { call });
  const rejected = await ask(statement);
  assert.deepEqual([rejected.isError, rejected.reply.error.code, "retry_confirmation" in rejected.reply], [true, "statement_rejected", false]);
  call.lost = true;
  const lost = await ask(statement);
  assert.equal(lost.reply.error.code, "statement_outcome_unknown", JSON.stringify(lost.reply));
  assert.match(lost.reply.retry_confirmation, /^[a-f0-9]{64}$/u);
  assert.equal(sent.length, 2);
  const again = await ask(statement);
  assert.deepEqual([again.reply.error.code, again.reply.retry_confirmation], ["statement_outcome_unknown", lost.reply.retry_confirmation]);
  assert.equal(sent.length, 2);
});

test("more queries at once than one pool admits all finish through the whole application, each with its own result", bounded, async (t) => {
  const { configuration, ask, sent } = await connected(t, { call: async ({ arguments: { query } }) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { content: [{ type: "resource", resource: { uri: "fabric://result.csv", text: `n\n${query.split(" ").at(-1)}\n` } }] };
  } });
  const count = configuration.settings.upstream_limits.max_concurrent_requests * 3;
  const replies = await Promise.all(Array.from({ length: count }, (_, index) => ask({ ...statement, query: `SELECT ${index}` })));
  assert.deepEqual(replies.map(({ reply }) => reply.rows), Array.from({ length: count }, (_, index) => [[String(index)]]));
  assert.equal(new Set(replies.map(({ reply }) => reply.result)).size, count);
  assert.equal(sent.length, count);
});

test("a profile that disables the server leaves the tool out", bounded, async (t) => {
  assert.match((await connected(t)).client.getInstructions(), /spotultra_query/u);
  const { client, tools, configuration } = await connected(t, { profile: { disabled_servers: ["spotultra/query"] } });
  assert.doesNotMatch(client.getInstructions(), /spotultra_query|\{/u);
  assert.deepEqual(tools.map((tool) => tool.name), [configuration.settings.tool.name, configuration.settings.tools.instructions.name, configuration.settings.tools.status.name]);
});
