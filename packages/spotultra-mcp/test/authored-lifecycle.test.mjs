import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, realpath, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { apiOperationsServer } from "@spotultra/server-api-operations";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createApplication } from "../dist/composition/application.js";
import { createGatewayServer } from "../dist/server/create-server.js";
import { violationsOf } from "../../../test/support/argument-violations.mjs";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));

async function configured(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-authored-lifecycle-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configuration = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, {
    home: join(directory, "state"), data_home: join(directory, "spotultra-data"), profile: join(directory, "profile.json"),
  });
  await mkdir(configuration.data_home);
  const { corpus_root: _ignored, ...unconfigured } = configuration;
  return { directory, unconfigured };
}

const apiId = settings.authored_servers["api-operations"].id;

async function selectionError(application) {
  return application.gateway.execute({ server_id: apiId, tool: "operation_search", arguments: { dimensions: ["list", "refresh", "refresh history", "semantic model", "workspace", null, "user"] } }).then(() => assert.fail("expected a refusal"), (error) => error);
}

test("an unconfigured corpus root fails only on selection and leaves other upstreams available", async (t) => {
  const { directory, unconfigured } = await configured(t);
  const application = await createApplication(unconfigured, async () => unconfigured);
  t.after(() => application.close());
  assert.equal((await selectionError(application)).code, "corpus_root_unconfigured");
  assert.deepEqual(await readdir(directory), ["spotultra-data"]);
});

test("an explicit corpus root that does not exist fails on selection by name and is not replaced by the installed corpus", async (t) => {
  const { directory, unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: join(directory, "unavailable-corpus"), corpus_source: "option" }, async () => unconfigured);
  t.after(() => application.close());
  const error = await selectionError(application);
  assert.ok(error.code === "corpus_root_missing" && error.message.includes(join(directory, "unavailable-corpus")) && error.message.includes("--corpus-root"), JSON.stringify(error));
  assert.deepEqual(await readdir(directory), ["spotultra-data"]);
});

test("an installed corpus that is not there yet fails on selection with the instruction to run setup", async (t) => {
  const { unconfigured } = await configured(t);
  assert.equal(unconfigured.corpus_source, "installed");
  const application = await createApplication({ ...unconfigured, corpus_root: join(unconfigured.data_home, "_operations") }, async () => unconfigured);
  t.after(() => application.close());
  const error = await selectionError(application);
  assert.ok(error.code === "corpus_root_unconfigured" && error.message.includes(`setup --data-home ${unconfigured.data_home}`) && error.message.includes(unconfigured.settings.corpus.package), JSON.stringify(error));
});

test("a corpus folder without an index fails selection without affecting other upstreams", async (t) => {
  const { unconfigured } = await configured(t);
  const empty = await realpath(await mkdtemp(join(tmpdir(), "spotultra-empty-corpus-")));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const application = await createApplication({ ...unconfigured, corpus_root: empty, corpus_source: "option" }, async () => unconfigured);
  t.after(() => application.close());
  assert.equal((await selectionError(application)).code, "authored_server_unavailable");
});

const siblingCorpus = process.env.SPOTULTRA_TEST_CORPUS_ROOT ?? fileURLToPath(new URL("../../../../spotultra-corpus", import.meta.url));

const catalogErrors = JSON.parse(await readFile(new URL("../../gateway-core/config/catalog/errors.json", import.meta.url), "utf8"));

async function assertNotOffered(application, id) {
  const unknown = { code: catalogErrors.codes.server_not_found };
  await assert.rejects(application.gateway.execute({ server_id: id, tool: "deploy_item", arguments: {} }), unknown);
}

test("an offered authored server is hosted and called by its own id, and a hidden one is not offered", async (t) => {
  const { unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: siblingCorpus, corpus_source: "option" }, async () => unconfigured);
  t.after(() => application.close());
  await assertNotOffered(application, settings.authored_servers.cli.id);
  const api = await application.gateway.execute({ server_id: apiId, tool: "operation_search", arguments: { dimensions: ["list", "refresh", "refresh history", "semantic model", "workspace", null, "user"] } });
  assert.equal(api.isError, false, JSON.stringify(api).slice(0, 400));
  assert.ok(Array.isArray(JSON.parse(api.content[0].text).items.rows));
});

test("operations returns api-operations' operation search first page, and the CLI server is not offered", async (t) => {
  const { unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: siblingCorpus, corpus_source: "option" }, async () => unconfigured);
  t.after(() => application.close());
  const found = await application.gateway.operations({ method: "GET", path: "/v1.0/myorg/groups/{}/datasets/{}/refreshes" });
  assert.equal(found.kind, "operation_search");
  assert.equal(found.server_id, settings.authored_servers["api-operations"].id);
  assert.equal(found.tool, "operation_search", JSON.stringify(found).slice(0, 400));
  assert.ok(Array.isArray(found.result.items) && found.result.items.length > 0, JSON.stringify(found).slice(0, 400));
  await assertNotOffered(application, settings.authored_servers.cli.id);
  t.diagnostic(`refresh history reply bytes: ${Buffer.byteLength(JSON.stringify(found))}`);
});

test("the gateway holds operation_search to its published seven-position list: a list of 8 or 6, a key-value object and a number in the list are refused before the server, and a valid list is searched", async (t) => {
  const { unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: siblingCorpus, corpus_source: "option" }, async () => unconfigured);
  t.after(() => application.close());
  const valid = ["list", "workspace", "whole", null, "tenant", null, "tenant admin"];
  for (const dimensions of [[...valid, "extra"], valid.slice(0, 6), { action: "list", resource: "workspace" }, ["list", 5, "whole", null, "tenant", null, "tenant admin"]]) {
    await assert.rejects(application.gateway.execute({ server_id: apiId, tool: "operation_search", arguments: { dimensions } }), (error) => error.code === "arguments_invalid" && violationsOf(error.details).every((violation) => violation.path.startsWith("/dimensions")), JSON.stringify(dimensions));
  }
  const called = await application.gateway.execute({ server_id: apiId, tool: "operation_search", arguments: { dimensions: valid, limit: 1 } });
  assert.equal(called.isError, false, JSON.stringify(called).slice(0, 400));
  const found = await application.gateway.operations({ dimensions: valid, limit: 1 });
  assert.equal(found.error, undefined, JSON.stringify(found).slice(0, 400));
  assert.deepEqual(found.result.dimensions, { action: "list", resource: "workspace", part: "whole", parent: null, scope: "tenant", selection: null, access: "tenant admin" });
});

test("a server turned off in the profile is left out, and the other authored server stays available", async (t) => {
  const { unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: siblingCorpus, corpus_source: "option", profile: { ...unconfigured.profile, disabled_servers: [settings.authored_servers.cli.id] } }, async () => unconfigured);
  t.after(() => application.close());
  await assertNotOffered(application, settings.authored_servers.cli.id);
  const api = await application.gateway.execute({ server_id: apiId, tool: "operation_search", arguments: { dimensions: ["list", "refresh", "refresh history", "semantic model", "workspace", null, "user"] } });
  assert.equal(api.isError, false, JSON.stringify(api).slice(0, 400));
});

async function searchToolOf(t, configuration, application) {
  const server = createGatewayServer(configuration, application.gateway, { instructions: application.instructions, dimensions_schema: application.dimensions_schema, compactSearch: application.compactSearch, exposed_tools: application.exposed_tools, status: application.status });
  const client = new Client({ name: "authored-search-schema", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport, { timeout: 2000, maxTotalTimeout: 2000 });
  const search = (await client.listTools()).tools.find((tool) => tool.name === settings.tools.instructions.name);
  return { search, client };
}

test("composition gives spotultra_search the dimensions schema and the compaction of the hosted server's declared search tool, and the corpus is not needed for them", async (t) => {
  const { unconfigured } = await configured(t);
  const application = await createApplication(unconfigured, async () => unconfigured);
  t.after(() => application.close());
  const declared = apiOperationsServer.search_tool;
  const owned = apiOperationsServer.searchSchema().properties[declared.dimensions_argument];
  assert.deepEqual(application.dimensions_schema, owned);
  assert.equal(application.compactSearch, apiOperationsServer.compactSearch);
  const { search } = await searchToolOf(t, unconfigured, application);
  const configuredSchema = settings.tools.instructions.input_schema;
  const context = { ...unconfigured.tool_schema.properties.context, ...configuredSchema.properties.context };
  assert.deepEqual(search.inputSchema, { ...configuredSchema, properties: { ...configuredSchema.properties, dimensions: owned, context } });
});

test("live search of spotultra/api-operations answers from its own MCP definitions: its identity instructions, the tools.json descriptions and the schemas it advertises", async (t) => {
  const { unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: siblingCorpus, corpus_source: "option" }, async () => unconfigured);
  t.after(() => application.close());
  const { search, client } = await searchToolOf(t, unconfigured, application);
  const ask = async (input) => JSON.parse((await client.callTool({ name: search.name, arguments: { mode: "servers", source: "live", server_id: apiId, ...input } }, { toolDefinition: search })).content[0].text);
  const authored = JSON.parse(await readFile(new URL("../../servers/api-operations/config/tools.json", import.meta.url), "utf8")).tools;
  const identity = JSON.parse(await readFile(new URL("../../servers/api-operations/config/server/identity.json", import.meta.url), "utf8"));
  assert.deepEqual(await ask({}), { server_id: apiId, source: "live", instructions: identity.instructions, tools: { columns: ["name", "description"], rows: authored.map((tool) => [tool.name, tool.description]) } });
  const owned = apiOperationsServer.searchSchema();
  const { type, description, ...detail } = owned.properties.dimensions;
  assert.deepEqual(await ask({ tool: "operation_search", parameter: ["dimensions"] }), {
    server_id: apiId, source: "live", tool: "operation_search",
    parameters: { columns: ["name", "type", "required", "description"], rows: [["dimensions", type, (owned.required ?? []).includes("dimensions"), description]] },
    parameter_schemas: { dimensions: detail },
  });
  const whole = await ask({ tool: "operation_search" });
  assert.equal(whole.description, authored.find((tool) => tool.name === "operation_search").description);
  assert.deepEqual(whole.parameters.rows.map(([name]) => name), Object.keys(owned.properties));
});
