import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertJson, createGateway, GatewayError } from "@spotultra/gateway-core";

import limitsFixture from "./fixtures/limits.json" with { type: "json" };
import definitions from "./fixtures/catalog.json" with { type: "json" };

const cases = JSON.parse(await readFile(new URL("./fixtures/gateway-cases.json", import.meta.url), "utf8"));
const defaultDefinition = definitions.find((entry) => entry.context.length === 0);
const itemDefinition = definitions.find((entry) => entry.id === "fixture/item");

function fixture({ definitions = [defaultDefinition], tools = [cases.tool], limits = limitsFixture, listTools, callTool, serverInfo } = {}) {
  const requests = { lists: [], calls: [] };
  const upstream = {
    async listTools(target, signal) {
      requests.lists.push({ target, signal });
      return listTools ? listTools(target, signal, requests.lists.length) : structuredClone(tools);
    },
    async callTool(target, name, input, signal, definition) {
      requests.calls.push({ target, name, input, signal, definition });
      return callTool ? callTool(target, name, input, signal, definition) : { accepted: true };
    },
    ...(serverInfo === undefined ? {} : { async serverInfo(target) { return serverInfo(target); } }),
    async close() {},
  };
  return { gateway: createGateway({ definitions, limits, upstream }), requests };
}

function descriptionRequest(definition = defaultDefinition, extra = {}, name = cases.tool.name) {
  return { mode: "search", server: definition.id, tool: name, detail_level: "full", ...extra };
}

async function describe(gateway, definition = defaultDefinition, extra = {}, name = cases.tool.name, signal) {
  const reply = await gateway.execute(descriptionRequest(definition, extra, name), signal);
  const server = reply.servers.find((entry) => entry.server_id === definition.id);
  assert.ok(server, `search returned ${definition.id}`);
  if (server.error !== undefined) throw Object.assign(new Error(server.error.message), server.error);
  const tool = server.tools.find((entry) => entry.tool === name);
  if (tool === undefined) throw Object.assign(new Error("tool not found"), { code: "tool_not_found", details: { tool: name } });
  return { kind: "tool_description", server_id: server.server_id, source: server.source, ...tool };
}

function callRequest(description, argumentsValue = cases.valid_arguments, extra = {}) {
  return {
    mode: "call",
    server_id: description.server_id,
    tool: description.tool,
    schema_sha256: description.schema_sha256,
    arguments: structuredClone(argumentsValue),
    ...extra,
  };
}

async function rejectsCode(promise, code, details) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof GatewayError);
    assert.equal(error.code, code);
    if (details !== undefined) assert.deepEqual(error.details, details);
    return true;
  });
}

function reverseKeys(value) {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, member]) => [key, reverseKeys(member)]));
  }
  return value;
}

function nested(levels) {
  let value = "leaf";
  for (let index = 0; index < levels; index += 1) value = { next: value };
  return value;
}

test("search with no server and no tool lists every server with all of its tools, names only by default", async () => {
  const { gateway, requests } = fixture({ definitions: definitions.filter((entry) => entry.context.length === 0), tools: [cases.tool, { ...structuredClone(cases.tool), name: "second_tool" }] });
  const reply = await gateway.execute({ mode: "search" });
  assert.equal(reply.kind, "search");
  assert.equal(reply.detail_level, "names");
  assert.deepEqual(Object.keys(reply), ["kind", "detail_level", "servers"]);
  assert.deepEqual(reply.servers, definitions.filter((entry) => entry.context.length === 0).map((entry) => ({ server_id: entry.id, tools: [cases.tool.name, "second_tool"] })));
  assert.equal(requests.lists.length, 2);
  assert.equal(requests.calls.length, 0);
});

test("server and tool are like matches: case-insensitive, any part, ignoring separators, by id then name and by name then title then description", async () => {
  const tools = [
    { ...structuredClone(cases.tool), name: "describe_item", title: "Other", description: "Unrelated." },
    { ...structuredClone(cases.tool), name: "list_things", title: "Item lister", description: "Unrelated." },
    { ...structuredClone(cases.tool), name: "run_query", title: "Query", description: "Runs against an item." },
    { ...structuredClone(cases.tool), name: "nothing_here", title: "Nothing", description: "Unrelated." },
  ];
  const plain = definitions.filter((entry) => entry.context.length === 0);
  const { gateway } = fixture({ definitions: plain, tools });
  for (const server of ["fixture/authoring", "FIXTURE_AUTHORING", "fixtureauthoring", "ＡＵＴＨＯＲＩＮＧ", "Power BI"]) {
    assert.deepEqual((await gateway.execute({ mode: "search", server })).servers.map((entry) => entry.server_id), ["fixture/authoring"], server);
  }
  const ordered = fixture({ definitions: [{ ...defaultDefinition, id: "a/other", name: "Widget tools" }, { ...defaultDefinition, id: "b/widget", name: "B" }], tools });
  assert.deepEqual((await ordered.gateway.execute({ mode: "search", server: "widget" })).servers.map((entry) => entry.server_id), ["b/widget", "a/other"]);
  const found = await gateway.execute({ mode: "search", server: "fixture/fabric", tool: "ITEM" });
  assert.deepEqual(found.servers[0].tools, ["describe_item", "list_things", "run_query"]);
  const none = await gateway.execute({ mode: "search", tool: "zzzqqq" });
  assert.deepEqual(none.servers, []);
});

test("a tool given alone returns every server that holds a like tool, each with only its matching tools", async () => {
  const plain = definitions.filter((entry) => entry.context.length === 0);
  const { gateway } = fixture({
    definitions: plain,
    listTools: (target) => target.definition.id === "fixture/fabric" ? [structuredClone(cases.tool), { ...structuredClone(cases.tool), name: "list_workspaces" }] : [{ ...structuredClone(cases.tool), name: "other" }],
  });
  const reply = await gateway.execute({ mode: "search", tool: "list-workspaces" });
  assert.deepEqual(reply.servers, [{ server_id: "fixture/fabric", tools: ["list_workspaces"] }]);
});

test("detail_level summary carries the server entry, its reported name and version, and bounded tool summaries without schemas", async () => {
  const tool = { ...structuredClone(cases.tool), description: "x".repeat(limitsFixture.summary_chars + 1) };
  const info = { name: "FixtureServer", version: "1.2.3" };
  const { gateway, requests } = fixture({ definitions: [defaultDefinition], tools: [tool], serverInfo: () => info });
  const reply = await gateway.execute({ mode: "search", server: defaultDefinition.id, detail_level: "summary" });
  const [server] = reply.servers;
  assert.deepEqual(server.server_info, info);
  assert.equal(server.server_id, defaultDefinition.id);
  assert.deepEqual(server.required_context, defaultDefinition.context);
  assert.deepEqual(server.requirements, defaultDefinition.requirements);
  assert.equal(requests.lists[0].target.endpoint, defaultDefinition.endpoint);
  assert.deepEqual(server.tools, [{ tool: tool.name, title: tool.title, description: tool.description.slice(0, limitsFixture.summary_chars), description_truncated: true, annotations: tool.annotations }]);
  const full = await gateway.execute({ mode: "search", server: defaultDefinition.id, detail_level: "full" });
  assert.equal(full.servers[0].tools[0].description, tool.description);
  assert.deepEqual(full.servers[0].tools[0].inputSchema, tool.inputSchema);
  assert.match(full.servers[0].tools[0].schema_sha256, /^[0-9a-f]{64}$/u);
  assert.deepEqual(full.servers[0].server_info, info);
  const names = await gateway.execute({ mode: "search", server: defaultDefinition.id });
  assert.deepEqual(names.servers, [{ server_id: defaultDefinition.id, tools: [tool.name] }]);
  assert.equal(requests.calls.length, 0);
});

const routing = JSON.parse(await readFile(new URL("../config/routing/gateway.json", import.meta.url), "utf8"));
const contractsJson = JSON.parse(await readFile(new URL("../config/contracts/json.json", import.meta.url), "utf8"));
const formerReplyLimit = 256 * 1024;
const assertDepth = (value, depth) => assertJson(value, Number.MAX_SAFE_INTEGER, depth, routing.catalog_search_kind);
const bytes = (value) => Buffer.byteLength(JSON.stringify(value), contractsJson.encoding);
const searchTool = {
  name: "catalog_lookup",
  description: "Look up catalog entries.",
  inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 32 } }, additionalProperties: false },
  annotations: { readOnlyHint: true },
};
const searching = { ...defaultDefinition, search_tool: { name: searchTool.name, query_argument: "query" } };
const textResult = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });
const catalogRequest = (extra = {}) => ({ mode: "operations", query: "entries", ...extra });
const part = ({ kind: _kind, server_id: _server, ...rest }) => rest;

function catalogFixture({ definition = searching, tools = [cases.tool, searchTool], callTool = () => textResult({ operations: ["one"] }) } = {}) {
  return fixture({ definitions: [definition], tools, callTool });
}

function assertCatalogError(reply, code) {
  assert.equal(reply.kind, "operation_search");
  assert.equal(reply.tool, searchTool.name);
  assert.equal(reply.error.code, code);
  assert.equal(reply.error.automatic_retry, false);
  assert.equal(Object.hasOwn(reply, "result"), false);
}

test("operations mode searches the server that declares an operations search and is refused when none does", async () => {
  const { gateway } = catalogFixture();
  const reply = await gateway.execute(catalogRequest());
  assert.deepEqual(reply, { kind: "operation_search", server_id: searching.id, tool: searchTool.name, result: { operations: ["one"] } });
  await rejectsCode(catalogFixture({ definition: defaultDefinition }).gateway.execute(catalogRequest()), "operations_unavailable");
});

test("a catalog search calls the declared tool once with the query and embeds its parsed answer, preferring structured content", async () => {
  const { gateway, requests } = catalogFixture();
  const reply = await gateway.execute(catalogRequest());
  assert.equal(requests.calls.length, 1);
  assert.equal(requests.calls[0].name, searchTool.name);
  assert.deepEqual(requests.calls[0].input, { query: "entries" });
  assert.deepEqual(part(reply), { tool: searchTool.name, result: { operations: ["one"] } });
  const structured = catalogFixture({ callTool: () => ({ structuredContent: { preferred: true }, ...textResult({ preferred: false }) }) });
  const preferred = await structured.gateway.execute(catalogRequest());
  assert.deepEqual(part(preferred), { tool: searchTool.name, result: { preferred: true } });
  const plain = catalogFixture({ callTool: () => textResult("plain words") });
  assert.deepEqual(part(await plain.gateway.execute(catalogRequest())), { tool: searchTool.name, result: "plain words" });
});

test("operations mode needs at least one of query, path, domain or method, refuses a blank one, and accepts no search fields", async () => {
  const { gateway, requests } = catalogFixture();
  for (const request of [{ mode: "operations" }, { mode: "operations", limit: 5 }, catalogRequest({ query: "   " }), catalogRequest({ path: "" }), catalogRequest({ server: "x" })]) {
    await rejectsCode(gateway.execute(request), "invalid_request");
  }
  assert.equal(requests.calls.length, 0);
});

const filteringTool = {
  ...searchTool,
  inputSchema: { type: "object", properties: { query: { type: "string" }, offset: { type: "integer" }, limit: { type: "integer" }, path: { type: "string" }, domain: { type: "string" }, method: { type: "string" } }, additionalProperties: false },
};
const filtering = { ...defaultDefinition, search_tool: { name: filteringTool.name, query_argument: "query", limit_argument: "limit", offset_argument: "offset", filter_arguments: { path: "path", domain: "domain", method: "method" } } };

test("operations mode forwards path, domain, method, offset and limit to the declared search, with or without a query", async () => {
  const { gateway, requests } = catalogFixture({ definition: filtering, tools: [cases.tool, filteringTool] });
  await gateway.execute({ mode: "operations", method: "GET", path: "/v1/workspaces/{}/reports" });
  await gateway.execute({ mode: "operations", query: "refresh", domain: "semantic models", offset: 20, limit: 10 });
  assert.deepEqual(requests.calls.map((call) => call.input), [
    { method: "GET", path: "/v1/workspaces/{}/reports" },
    { query: "refresh", domain: "semantic models", offset: 20, limit: 10 },
  ]);
});

test("a field the declared search does not take is reported and nothing is searched", async () => {
  const { gateway, requests } = catalogFixture();
  for (const [request, field] of [[{ mode: "operations", path: "/v1/items" }, "path"], [catalogRequest({ offset: 1 }), "offset"]]) {
    const reply = await gateway.execute(request);
    assertCatalogError(reply, routing.codes.operations_argument_unsupported);
    assert.deepEqual(part(reply).error.details, { field });
  }
  assert.equal(requests.calls.length, 0);
});

test("a failed catalog search keeps the tool list and reports its error without automatic retry", async () => {
  const refusal = { error: { code: "words_unknown" } };
  const failed = await catalogFixture({ callTool: () => ({ isError: true, ...textResult(refusal) }) }).gateway.execute(catalogRequest());
  assertCatalogError(failed, routing.codes.catalog_search_failed);
  assert.deepEqual(part(failed).error.details, refusal);
  const thrown = await catalogFixture({ callTool: () => { throw new Error("Connection reset."); } }).gateway.execute(catalogRequest());
  assertCatalogError(thrown, "upstream_unavailable");
  const gatewayError = await catalogFixture({ callTool: () => { throw new GatewayError("upstream_interaction_required", "Interaction required."); } }).gateway.execute(catalogRequest());
  assertCatalogError(gatewayError, "upstream_interaction_required");
  const writable = { ...searchTool, annotations: { readOnlyHint: false } };
  const notReadOnly = catalogFixture({ tools: [cases.tool, writable] });
  assertCatalogError(await notReadOnly.gateway.execute(catalogRequest()), routing.codes.catalog_search_refused);
  assert.equal(notReadOnly.requests.calls.length, 0);
  const missing = catalogFixture({ tools: [cases.tool] });
  assertCatalogError(await missing.gateway.execute(catalogRequest()), routing.codes.catalog_search_refused);
  assert.equal(missing.requests.calls.length, 0);
  const invalid = catalogFixture();
  const tooLong = await invalid.gateway.execute(catalogRequest({ query: "entries ".repeat(8) }));
  assertCatalogError(tooLong, "arguments_invalid");
  const [limit, ...others] = part(tooLong).error.details.violations;
  assert.deepEqual(others, []);
  assert.equal(part(tooLong).error.details.tool, searchTool.name);
  assert.deepEqual([limit.path, limit.rule, limit.constraint, limit.accepts], ["/query", "maxLength", 32, searchTool.inputSchema.properties.query]);
  assert.equal(JSON.stringify(part(tooLong)).includes("entries"), false);
  assert.equal(invalid.requests.calls.length, 0);
});

test("a large catalog error retains its explanation and redacts credentials", async () => {
  const message = "x".repeat(formerReplyLimit);
  const details = { message, password: "fixture-secret" };
  const { gateway, requests } = catalogFixture({ callTool: () => ({ isError: true, ...textResult(details) }) });
  const reply = await gateway.execute(catalogRequest());
  assertCatalogError(reply, routing.codes.catalog_search_failed);
  assert.deepEqual(part(reply).error.details, { message, password: "[redacted]" });
  assert.equal(requests.calls.length, 1);
});

test("a catalog search answer within the depth limit on its own but not one level down is refused and the tool list is kept", async () => {
  let nested = 0;
  for (let level = 1; level < limitsFixture.json_max_depth; level += 1) nested = [nested];
  const part = { tool: searchTool.name, result: nested };
  assert.doesNotThrow(() => assertDepth(part, limitsFixture.json_max_depth));
  assert.throws(() => assertDepth(part, limitsFixture.json_max_depth - 1));
  const reply = await catalogFixture({ callTool: () => textResult(nested) }).gateway.execute(catalogRequest());
  assertCatalogError(reply, `${routing.catalog_search_kind}${contractsJson.code_suffixes.too_deep}`);
});

test("a catalog search returns the complete matching answer beyond the former reply limit", async () => {
  const operations = ["€".repeat(formerReplyLimit), "final operation"];
  const { gateway, requests } = catalogFixture({ callTool: () => textResult({ operations }) });
  const reply = await gateway.execute(catalogRequest());
  assert.deepEqual(part(reply), { tool: searchTool.name, result: { operations } });
  assert.equal(requests.calls.length, 1);
});

test("cancellation during the catalog search call is re-raised and no reply is returned", async () => {
  const controller = new AbortController();
  const { gateway, requests } = catalogFixture({ callTool: () => { controller.abort(); throw new Error("Interrupted."); } });
  await rejectsCode(gateway.execute(catalogRequest(), controller.signal), "request_cancelled");
  assert.equal(requests.calls.length, 1);
});

async function callResult(result) {
  const { gateway } = fixture({ callTool: () => structuredClone(result) });
  const description = await describe(gateway);
  return gateway.execute(callRequest(description));
}

const structured = { accepted: true, label: "ready", counts: { done: 2, left: 0 } };
const textBlock = (value) => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) });

test("a call result drops its single text block when it is the exact JSON copy of structuredContent, in any key order", async (t) => {
  const same = { structuredContent: structured, content: [textBlock(structured)] };
  const reply = await callResult(same);
  assert.deepEqual(reply.result, { structuredContent: structured });
  const reordered = await callResult({ structuredContent: structured, content: [textBlock({ counts: { left: 0, done: 2 }, label: "ready", accepted: true })] });
  assert.deepEqual(reordered.result, { structuredContent: structured });
  const restored = { ...reply, result: same };
  t.diagnostic(`call reply bytes with the duplicate text dropped: ${bytes(reply)}`);
  t.diagnostic(`call reply bytes with the text block restored: ${bytes(restored)}`);
  assert.ok(bytes(reply) < bytes(restored));
});

test("a call result whose text is not the exact copy of structuredContent is returned as the upstream sent it", async () => {
  const kept = [
    { structuredContent: structured, content: [textBlock({ ...structured, label: "not ready" })] },
    { structuredContent: structured, content: [textBlock(structured), textBlock(structured)] },
    { structuredContent: structured, content: [textBlock("not json")] },
    { structuredContent: structured, content: [{ ...textBlock(structured), annotations: { audience: ["user"] } }] },
    { structuredContent: structured, content: [textBlock(structured)], isError: true },
    { content: [textBlock(structured)] },
  ];
  for (const result of kept) assert.deepEqual((await callResult(result)).result, result);
});

test("a search returns every tool in one reply when offset and limit are left out", async () => {
  const tools = Array.from({ length: 40 }, (_, index) => ({ ...structuredClone(cases.tool), name: `tool_${index}` }));
  const { gateway, requests } = fixture({ tools });
  const reply = await gateway.execute({ mode: "search", server: defaultDefinition.id });
  assert.deepEqual(reply.servers[0].tools, tools.map((tool) => tool.name));
  assert.equal(["total", "offset", "limit", "next_offset"].some((key) => Object.hasOwn(reply, key)), false);
  assert.equal(requests.lists.length, 1);
  assert.equal(requests.calls.length, 0);
});

test("a catalog search passes the request's limit on only when the server declares a limit argument", async () => {
  const limited = { ...searching, search_tool: { ...searching.search_tool, limit_argument: "limit" } };
  const limitedTool = { ...searchTool, inputSchema: { ...searchTool.inputSchema, properties: { ...searchTool.inputSchema.properties, limit: { type: "integer", minimum: 1 } } } };
  const declared = catalogFixture({ definition: limited, tools: [cases.tool, limitedTool] });
  await declared.gateway.execute(catalogRequest({ limit: 3 }));
  await declared.gateway.execute(catalogRequest());
  assert.deepEqual(declared.requests.calls.map((call) => call.input), [{ query: "entries", limit: 3 }, { query: "entries" }]);
  const undeclared = catalogFixture();
  await undeclared.gateway.execute(catalogRequest({ limit: 3 }));
  assert.deepEqual(undeclared.requests.calls.map((call) => call.input), [{ query: "entries" }]);
});

test("offset and limit count tools across servers, keep the reply grouped by server and have no default", async () => {
  const tools = Array.from({ length: 3 }, (_, index) => ({ ...structuredClone(cases.tool), name: `tool_${index}` }));
  const definitions = ["a", "b"].map((name) => ({ ...defaultDefinition, id: `${defaultDefinition.id}-${name}` }));
  const { gateway } = fixture({ tools, definitions });
  const seen = [];
  let offset = 0;
  do {
    const reply = await gateway.execute({ mode: "search", offset, limit: 2 });
    assert.deepEqual([reply.total, reply.offset, reply.limit], [6, offset, 2]);
    for (const server of reply.servers) seen.push(...server.tools.map((tool) => `${server.server_id}:${tool}`));
    offset = reply.next_offset;
  } while (offset !== null);
  assert.deepEqual(seen, definitions.flatMap((entry) => tools.map((tool) => `${entry.id}:${tool.name}`)));
  const middle = await gateway.execute({ mode: "search", offset: 2, limit: 2 });
  assert.deepEqual(middle.servers, [{ server_id: definitions[0].id, tools: ["tool_2"] }, { server_id: definitions[1].id, tools: ["tool_0"] }]);
  const rest = await gateway.execute({ mode: "search", offset: 4 });
  assert.deepEqual([rest.total, rest.offset, rest.next_offset, Object.hasOwn(rest, "limit")], [6, 4, null, false]);
  const past = await gateway.execute({ mode: "search", offset: 10, limit: 2 });
  assert.deepEqual([past.servers, past.next_offset], [[], null]);
});

test("describe returns one full tool definition and a canonical SHA-256 digest", async () => {
  let tools = [structuredClone(cases.tool), { ...structuredClone(cases.tool), name: "unselected_tool" }];
  const { gateway, requests } = fixture({ listTools: () => tools });
  const first = await describe(gateway);
  assert.equal(first.kind, "tool_description");
  assert.equal(first.tool, cases.tool.name);
  assert.deepEqual(first.inputSchema, cases.tool.inputSchema);
  assert.deepEqual(first.outputSchema, cases.tool.outputSchema);
  assert.deepEqual(first.annotations, cases.tool.annotations);
  assert.match(first.schema_sha256, /^[0-9a-f]{64}$/u);
  assert.equal(JSON.stringify(first).includes("unselected_tool"), false);
  tools = tools.map(reverseKeys);
  const reordered = await describe(gateway);
  assert.equal(reordered.schema_sha256, first.schema_sha256);
  tools[0].inputSchema.required = ["label", "repeat"];
  const changed = await describe(gateway);
  assert.notEqual(changed.schema_sha256, first.schema_sha256);
  assert.equal(requests.calls.length, 0);
});

test("valid calls refresh the catalog and execute exactly once with the reviewed definition", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ listTools: (_target, _signal, count) => [count === 1 ? structuredClone(cases.tool) : reverseKeys(cases.tool)] });
  const description = await describe(gateway);
  const request = callRequest(description);
  const reply = await gateway.execute(request, controller.signal);
  assert.equal(reply.kind, "tool_result");
  assert.equal(reply.schema_sha256, description.schema_sha256);
  assert.deepEqual(reply.result, { accepted: true });
  assert.equal(requests.lists.length, 2);
  assert.equal(requests.calls.length, 1);
  const call = requests.calls[0];
  assert.equal(call.name, cases.tool.name);
  assert.deepEqual(call.input, cases.valid_arguments);
  assert.deepEqual(call.definition, cases.tool);
  assert.equal(call.signal, controller.signal);
  assert.equal(call.target.connection_key, requests.lists[1].target.connection_key);
  assert.deepEqual(request.arguments, cases.valid_arguments);
});

test("argument validation does not add upstream defaults", async () => {
  const { gateway, requests } = fixture();
  const description = await describe(gateway);
  const input = { label: "reviewed" };
  await gateway.execute(callRequest(description, input));
  assert.deepEqual(requests.calls[0].input, input);
  assert.equal(Object.hasOwn(requests.calls[0].input, "repeat"), false);
});

for (const entry of cases.invalid_arguments) {
  test(`invalid arguments reject ${entry.name} before any call`, async () => {
    const { gateway, requests } = fixture();
    const description = await describe(gateway);
    const request = callRequest(description, entry.value);
    await rejectsCode(gateway.execute(request), "arguments_invalid");
    assert.equal(requests.lists.length, 2);
    assert.equal(requests.calls.length, 0);
    assert.deepEqual(request.arguments, entry.value);
  });
}

for (const change of ["inputSchema", "outputSchema", "annotations", "description"]) {
  // annotations: a write tool whose destructive hint flips still has a changed definition.
  test(`changed ${change} returns the new description in place of the call and never executes`, async () => {
    let current = structuredClone(cases.tool);
    const { gateway, requests } = fixture({ listTools: () => [current] });
    const description = await describe(gateway);
    if (change === "inputSchema") current.inputSchema.required.push("repeat");
    if (change === "outputSchema") current.outputSchema.properties.accepted.type = "string";
    if (change === "annotations") current.annotations.destructiveHint = false;
    if (change === "description") current.description += " The behavior changed.";
    const refused = await gateway.execute(callRequest(description));
    assert.equal(requests.lists.length, 2);
    assert.equal(requests.calls.length, 0);
    const refreshed = await describe(gateway);
    assert.notEqual(refreshed.schema_sha256, description.schema_sha256);
    assert.deepEqual(refreshed[change], current[change]);
    const { call_sent: sent, reason, hint, ...shown } = refused;
    assert.deepEqual([sent, reason, typeof hint], [false, "schema_changed", "string"]);
    assert.deepEqual(shown, refreshed);
    assert.equal(requests.calls.length, 0);
  });
}

test("a read-only tool is called without schema_sha256, and a stale digest does not block it", async () => {
  const tool = { ...structuredClone(cases.tool), annotations: { readOnlyHint: true } };
  const { gateway, requests } = fixture({ tools: [tool] });
  const result = await gateway.execute({ mode: "call", server_id: defaultDefinition.id, tool: tool.name, arguments: cases.valid_arguments });
  assert.notEqual(result.call_sent, false);
  await gateway.execute({ mode: "call", server_id: defaultDefinition.id, tool: tool.name, schema_sha256: "0".repeat(64), arguments: cases.valid_arguments });
  assert.equal(requests.calls.length, 2);
});

test("a write tool without schema_sha256 is still refused", async () => {
  const { gateway, requests } = fixture();
  const refused = await gateway.execute({ mode: "call", server_id: defaultDefinition.id, tool: cases.tool.name, arguments: cases.valid_arguments });
  assert.deepEqual([refused.call_sent, refused.reason], [false, "schema_required"]);
  assert.equal(requests.calls.length, 0);
});

test("a tool removed after description cannot execute", async () => {
  const { gateway, requests } = fixture({ listTools: (_target, _signal, count) => count === 1 ? [cases.tool] : [] });
  const description = await describe(gateway);
  await rejectsCode(gateway.execute(callRequest(description)), "tool_not_found");
  assert.equal(requests.calls.length, 0);
});

for (const entry of cases.dialects) {
  test(`${entry.name} validates current arguments without replay`, async () => {
    const tool = { ...structuredClone(cases.tool), inputSchema: entry.schema };
    const { gateway, requests } = fixture({ tools: [tool] });
    const description = await describe(gateway);
    for (const invalid of entry.invalid) await rejectsCode(gateway.execute(callRequest(description, invalid)), "arguments_invalid");
    assert.equal(requests.calls.length, 0);
    await gateway.execute(callRequest(description, entry.valid));
    assert.equal(requests.calls.length, 1);
    assert.deepEqual(requests.calls[0].input, entry.valid);
  });
}

test("an unsupported schema fails safely before calling the upstream", async () => {
  const tool = { ...structuredClone(cases.tool), inputSchema: { $schema: "https://schemas.example.invalid/unavailable", type: "object" } };
  const { gateway, requests } = fixture({ tools: [tool] });
  const description = await describe(gateway);
  await rejectsCode(gateway.execute(callRequest(description)), "upstream_schema_unsupported");
  assert.equal(requests.calls.length, 0);
});

for (const entry of cases.invalid_context) {
  test(`item context rejects ${entry.name} on a call before contacting an upstream`, async () => {
    const { gateway, requests } = fixture({ definitions: [itemDefinition] });
    const request = { mode: "call", server_id: itemDefinition.id, tool: cases.tool.name, arguments: {}, ...(entry.value === undefined ? {} : { context: entry.value }) };
    await rejectsCode(gateway.execute(request), entry.code, entry.code === "context_required" ? { required_context: itemDefinition.context } : undefined);
    assert.deepEqual(requests, { lists: [], calls: [] });
  });
}

test("a search lists an item-bound server without context as a context_required error and still lists the others", async () => {
  const { gateway, requests } = fixture({ definitions });
  const reply = await gateway.execute({ mode: "search", detail_level: "summary" });
  const item = reply.servers.find((entry) => entry.server_id === itemDefinition.id);
  assert.equal(item.error.code, "context_required");
  assert.deepEqual(item.error.details, { required_context: itemDefinition.context });
  assert.equal(Object.hasOwn(item, "tools"), false);
  assert.equal(reply.servers.filter((entry) => entry.tools !== undefined).length, definitions.length - 1);
  assert.equal(requests.lists.some((entry) => entry.target.definition.id === itemDefinition.id), false);
});

test("valid UUID context binds endpoints and isolates item connection keys", async () => {
  const { gateway, requests } = fixture({ definitions: [itemDefinition] });
  const context = Object.fromEntries(Object.entries(cases.context).map(([key, value]) => [key, value.toUpperCase()]));
  const description = await describe(gateway, itemDefinition, { context });
  await gateway.execute(callRequest(description, cases.valid_arguments, { context }));
  const firstTarget = requests.lists[0].target;
  assert.equal(firstTarget.endpoint, itemDefinition.endpoint.replace("{workspaceId}", context.workspaceId).replace("{itemId}", context.itemId));
  assert.equal(requests.calls[0].target.endpoint, firstTarget.endpoint);
  assert.equal(requests.calls[0].target.connection_key, firstTarget.connection_key);
  await gateway.execute({ mode: "search", server: itemDefinition.id, context: { ...context, itemId: cases.other_item_id } });
  assert.notEqual(requests.lists[2].target.endpoint, firstTarget.endpoint);
  assert.notEqual(requests.lists[2].target.connection_key, firstTarget.connection_key);
});

for (const source of [undefined, "shipped", "user"]) {
  test(`${source ?? "unknown"} provenance survives each progressive response`, async () => {
    const definition = { ...structuredClone(defaultDefinition), ...(source === undefined ? {} : { source }) };
    const { gateway } = fixture({ definitions: [definition] });
    const selected = await gateway.execute({ mode: "search", detail_level: "summary" });
    const description = await describe(gateway, definition);
    const result = await gateway.execute(callRequest(description));
    assert.deepEqual([selected.servers[0].source, description.source, result.source], Array(3).fill(source ?? "unknown"));
  });
}

test("the gateway sets no size of its own on a request: one past the former 256 KiB ceiling, escaped or not, is served", async () => {
  const { gateway, requests } = fixture();
  for (const tool of ["é".repeat(262144), "x\n".repeat(131072)]) {
    const request = { mode: "search", tool };
    assert.ok(Buffer.byteLength(JSON.stringify(request), "utf8") > 262144);
    assert.equal(Array.isArray((await gateway.execute(request)).servers), true);
  }
  assert.equal(requests.calls.length, 0);
});

test("request nesting accepts the configured depth and rejects the next level before discovery", async () => {
  const tool = { ...structuredClone(cases.tool), inputSchema: { type: "object" } };
  const { gateway, requests } = fixture({ tools: [tool] });
  const description = await describe(gateway);
  await gateway.execute(callRequest(description, { payload: nested(limitsFixture.json_max_depth - 2) }));
  assert.equal(requests.calls.length, 1);
  const previousLists = requests.lists.length;
  await rejectsCode(gateway.execute(callRequest(description, { payload: nested(limitsFixture.json_max_depth - 1) })), "request_too_deep");
  assert.equal(requests.lists.length, previousLists);
  assert.equal(requests.calls.length, 1);
});

test("non JSON request values reject without invoking accessors or upstreams", async () => {
  const { gateway, requests } = fixture();
  let getterCalls = 0;
  const getter = { mode: "search" };
  Object.defineProperty(getter, "tool", { enumerable: true, get() { getterCalls += 1; return "untrusted"; } });
  const cyclic = { mode: "search" };
  cyclic.self = cyclic;
  const inputs = [getter, cyclic, { mode: "search", tool: undefined }, { mode: "operations", query: Infinity }, { mode: "search", context: new Date(0) }];
  for (const value of inputs) await rejectsCode(gateway.execute(value), "request_invalid");
  assert.equal(getterCalls, 0);
  assert.deepEqual(requests, { lists: [], calls: [] });
});

test("invalid request shapes reject before discovery", async () => {
  const { gateway, requests } = fixture();
  const inputs = [
    { mode: "search", limit: 0 },
    { mode: "search", limit: 1.5 },
    { mode: "search", offset: -1 },
    { mode: "search", offset: "1" },
    { mode: "search", detail_level: "everything" },
    { mode: "search", server_id: defaultDefinition.id },
    { mode: "search", query: "entries" },
    { mode: "describe", server_id: defaultDefinition.id, tool: cases.tool.name },
    { mode: "call", tool: cases.tool.name, arguments: {} },
    { mode: "call", server: defaultDefinition.id, tool: cases.tool.name, arguments: {} },
    { mode: "call", server_id: defaultDefinition.id, tool: cases.tool.name, schema_sha256: "unreviewed", arguments: {} },
    { mode: "call", server_id: defaultDefinition.id, tool: cases.tool.name, schema_sha256: "0".repeat(64), arguments: [] },
    { mode: "search", unexpected: true },
  ];
  for (const value of inputs) await rejectsCode(gateway.execute(value), "invalid_request");
  assert.deepEqual(requests, { lists: [], calls: [] });
});

test("large completed results reach the caller intact after a single call", async () => {
  const result = { body: "x".repeat(formerReplyLimit), last: "final record" };
  const { gateway, requests } = fixture({ callTool: () => result });
  const description = await describe(gateway);
  const reply = await gateway.execute(callRequest(description));
  assert.deepEqual(reply.result, result);
  assert.equal(requests.calls.length, 1);
});

test("large descriptions and schemas remain discoverable and callable with the reviewed digest", async () => {
  const text = "description ".repeat(Math.ceil(formerReplyLimit / "description ".length));
  const tool = {
    ...cases.tool, description: text,
    inputSchema: { ...cases.tool.inputSchema, description: text },
    outputSchema: { ...cases.tool.outputSchema, description: text },
  };
  const { gateway, requests } = fixture({ tools: [tool] });
  const found = await gateway.execute({ mode: "search", server: defaultDefinition.id });
  assert.deepEqual(found.servers[0].tools, [tool.name]);
  const described = await describe(gateway);
  assert.equal(described.description, text);
  assert.deepEqual(described.inputSchema, tool.inputSchema);
  assert.deepEqual(described.outputSchema, tool.outputSchema);
  assert.deepEqual((await gateway.execute(callRequest(described))).result, { accepted: true });
  assert.equal(requests.calls.length, 1);
});

test("excessively nested completed results retain completion facts", async () => {
  const { gateway, requests } = fixture({ callTool: () => ({ body: nested(limitsFixture.json_max_depth) }) });
  const description = await describe(gateway);
  await rejectsCode(gateway.execute(callRequest(description)), "result_too_deep", { upstream_call_completed: true });
  assert.equal(requests.calls.length, 1);
});

test("cancellation after an oversized call result still records upstream completion", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ callTool: () => { controller.abort(); return { body: "x".repeat(formerReplyLimit) }; } });
  const description = await describe(gateway);
  await rejectsCode(gateway.execute(callRequest(description), controller.signal), "request_cancelled", { upstream_call_completed: true });
  assert.equal(requests.calls.length, 1);
  assert.equal(requests.lists.length, 2);
});

test("upstream call failures preserve uncertainty and never retry", async () => {
  const { gateway, requests } = fixture({ callTool: () => { throw new Error("The connection closed after submission."); } });
  const description = await describe(gateway);
  await rejectsCode(gateway.execute(callRequest(description)), "upstream_unavailable", { automatic_retry: false, execution_outcome: "not_established" });
  assert.equal(requests.calls.length, 1);
  assert.equal(requests.lists.length, 2);
});

test("typed upstream failures retain their cause while enforcing no retry and uncertainty", async () => {
  const { gateway, requests } = fixture({ callTool: () => { throw new GatewayError("upstream_timeout", "A fixture timeout.", { request_id: "fixture-request", automatic_retry: true, execution_outcome: "completed" }); } });
  const description = await describe(gateway);
  await rejectsCode(gateway.execute(callRequest(description)), "upstream_timeout", { request_id: "fixture-request", automatic_retry: false, execution_outcome: "not_established" });
  assert.equal(requests.calls.length, 1);
});

test("cancellation while an upstream call fails records an uncertain execution outcome", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ callTool: () => { controller.abort(); throw new Error("Interrupted after submission."); } });
  const description = await describe(gateway);
  await rejectsCode(gateway.execute(callRequest(description), controller.signal), "request_cancelled", { automatic_retry: false, execution_outcome: "not_established" });
  assert.equal(requests.calls.length, 1);
});

test("an already cancelled request contacts no upstream", async () => {
  const controller = new AbortController();
  controller.abort();
  const { gateway, requests } = fixture();
  await rejectsCode(describe(gateway, defaultDefinition, {}, cases.tool.name, controller.signal), "request_cancelled");
  assert.deepEqual(requests, { lists: [], calls: [] });
});

test("a server that fails to list its tools comes back with an error entry and the others are still listed", async () => {
  const plain = definitions.filter((entry) => entry.context.length === 0);
  const { gateway, requests } = fixture({ definitions: plain, listTools: (target) => { if (target.definition.id === defaultDefinition.id) throw new Error("Selected fixture upstream is unavailable."); return [structuredClone(cases.tool)]; } });
  const reply = await gateway.execute({ mode: "search" });
  assert.deepEqual(reply.servers.find((entry) => entry.server_id === defaultDefinition.id).error.code, "upstream_unavailable");
  assert.deepEqual(reply.servers.filter((entry) => entry.server_id !== defaultDefinition.id).map((entry) => entry.tools), [[cases.tool.name]]);
  const filtered = await gateway.execute({ mode: "search", tool: cases.tool.name });
  assert.equal(filtered.servers.length, plain.length);
  assert.equal(requests.calls.length, 0);
});

test("a large invalid input is refused quickly, with the report cut at the configured number and the rest counted", async () => {
  const toolsConfig = JSON.parse(await readFile(new URL("../config/routing/tools.json", import.meta.url), "utf8")).argument_diagnostics;
  const listTool = { ...cases.tool, inputSchema: { type: "object", properties: { items: { type: "array", items: { type: "string" } } } } };
  const { gateway, requests } = fixture({ tools: [listTool] });
  const description = await describe(gateway);
  const count = 65536;
  const started = performance.now();
  const refused = await gateway.execute(callRequest(description, { items: Array(count).fill(1) })).then(() => undefined, (error) => error);
  const elapsed = performance.now() - started;
  assert.ok(refused instanceof GatewayError);
  assert.equal(refused.code, "arguments_invalid");
  const details = refused.details;
  assert.equal(details.violations.length, toolsConfig.max_violations);
  assert.equal(details.violations_omitted, count - toolsConfig.max_violations);
  assert.equal(details.violations_note, toolsConfig.notes.cut);
  assert.deepEqual(details.violations.slice(0, 2).map((entry) => [entry.path, entry.rule]), [["/items/0", "type"], ["/items/1", "type"]]);
  assert.ok(elapsed < 10000, `${count} invalid items took ${Math.round(elapsed)} ms`);
  assert.equal(requests.calls.length, 0);
});

test("a call without schema_sha256 sends nothing and returns the tool's description with the digest to call with", async () => {
  const { gateway, requests } = fixture();
  const description = await describe(gateway);
  const { schema_sha256: _digest, ...unhashed } = callRequest(description);
  const refused = await gateway.execute(unhashed);
  assert.equal(requests.calls.length, 0);
  const { call_sent: sent, reason, hint, ...shown } = refused;
  assert.deepEqual([sent, reason, typeof hint], [false, "schema_required", "string"]);
  assert.deepEqual(shown, description);
  const result = await gateway.execute(callRequest(refused));
  assert.equal(result.kind, "tool_result");
  assert.equal(requests.calls.length, 1);
  await rejectsCode(gateway.execute({ ...unhashed, schema_sha256: "ABC" }), "invalid_request");
  const { arguments: _arguments, ...bare } = unhashed;
  await rejectsCode(gateway.execute(bare), "invalid_request");
  assert.equal(requests.calls.length, 1);
});

test("mode, detail_level, server_id, tool and schema_sha256 values ignore case; the upstream gets the tool's own name", async () => {
  const { gateway, requests } = fixture();
  const searched = await gateway.execute({ mode: "SEARCH", server: defaultDefinition.id, detail_level: "Full" });
  assert.equal(searched.detail_level, "full");
  const description = await describe(gateway);
  const result = await gateway.execute(callRequest(description, undefined, { mode: "Call", server_id: description.server_id.toUpperCase(), tool: description.tool.toUpperCase(), schema_sha256: description.schema_sha256.toUpperCase() }));
  assert.equal(result.kind, "tool_result");
  assert.equal(result.server_id, defaultDefinition.id);
  assert.equal(result.tool, cases.tool.name);
  assert.deepEqual(requests.calls.map((call) => call.name), [cases.tool.name]);
});

test("a call naming a tool that differs only by case from two tools is refused with both names, and an exact name still wins", async () => {
  const lower = { ...cases.tool, annotations: { ...cases.tool.annotations, readOnlyHint: true } };
  const upper = { ...lower, name: lower.name.toUpperCase() };
  const { gateway, requests } = fixture({ tools: [lower, upper] });
  const call = (tool) => gateway.execute({ mode: "call", server_id: defaultDefinition.id, tool, arguments: structuredClone(cases.valid_arguments) });
  const mixed = lower.name[0].toUpperCase() + lower.name.slice(1);
  await rejectsCode(call(mixed), "tool_ambiguous", { tool: mixed, matches: [lower.name, upper.name] });
  assert.equal(requests.calls.length, 0);
  await call(upper.name);
  assert.deepEqual(requests.calls.map((entry) => entry.name), [upper.name]);
});

test("server ids that differ only by case are refused as duplicates", () => {
  assert.throws(() => fixture({ definitions: [defaultDefinition, { ...defaultDefinition, id: defaultDefinition.id.toUpperCase() }] }), (error) => error.code === "configuration_invalid");
});

test("a full search describes several tools of one server at once, each the same as searched alone", async () => {
  const { gateway, requests } = fixture({ tools: [cases.tool, searchTool] });
  const both = await gateway.execute({ mode: "search", server: defaultDefinition.id, detail_level: "full" });
  const alone = await Promise.all([cases.tool.name, searchTool.name].map((tool) => describe(gateway, defaultDefinition, {}, tool)));
  assert.deepEqual(both.servers[0].tools, alone.map(({ kind: _kind, server_id: _server, source: _source, ...rest }) => rest));
  assert.equal(requests.calls.length, 0);
});

test("a catalog search sends only the query to the server's search tool", async () => {
  const declared = catalogFixture();
  await declared.gateway.execute(catalogRequest());
  assert.deepEqual(declared.requests.calls.map((call) => call.input), [{ query: "entries" }]);
});

test("typed call failures keep their code and message even when cancellation coincides", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ callTool: () => {
    controller.abort();
    throw new GatewayError("upstream_timeout", "A fixture timeout.", { request_id: "fixture-request", automatic_retry: true, execution_outcome: "completed" });
  } });
  const description = await describe(gateway);
  await assert.rejects(gateway.execute(callRequest(description), controller.signal), (error) => {
    assert.ok(error instanceof GatewayError);
    assert.equal(error.code, "upstream_timeout");
    assert.equal(error.message, "A fixture timeout.");
    assert.deepEqual(error.details, { request_id: "fixture-request", automatic_retry: false, execution_outcome: "not_established" });
    return true;
  });
  assert.equal(requests.calls.length, 1);
});

test("typed reply-processing failures retain their details and record completion", async () => {
  const result = {};
  Object.defineProperty(result, "content", { get() { throw new GatewayError("fixture_processing", "Cannot process reply.", { request_id: "fixture-request" }); } });
  const { gateway, requests } = fixture({ callTool: () => result });
  const description = await describe(gateway);
  await rejectsCode(gateway.execute(callRequest(description)), "fixture_processing", { request_id: "fixture-request", upstream_call_completed: true });
  assert.equal(requests.calls.length, 1);
});

test("untyped reply-processing failures use the outer gateway boundary without call outcome details", async () => {
  for (const cancelled of [false, true]) {
    const controller = new AbortController();
    const result = {};
    Object.defineProperty(result, "content", { get() {
      if (cancelled) controller.abort();
      throw new Error("Cannot process reply.");
    } });
    const { gateway, requests } = fixture({ callTool: () => result });
    const description = await describe(gateway);
    await assert.rejects(gateway.execute(callRequest(description), controller.signal), (error) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.code, cancelled ? "request_cancelled" : "upstream_unavailable");
      assert.equal(error.details, undefined);
      return true;
    });
    assert.equal(requests.calls.length, 1);
  }
});

test("a successful call never accesses the diagnostics service", async () => {
  let reads = 0;
  const input = {
    definitions: [defaultDefinition], limits: limitsFixture,
    upstream: { async listTools() { return [cases.tool]; }, async callTool() { return { accepted: true }; }, async close() {} },
    get diagnostics() { reads += 1; throw new Error("Diagnostics must not be read on success."); },
  };
  const gateway = createGateway(input);
  const description = await describe(gateway);
  assert.deepEqual((await gateway.execute(callRequest(description))).result, { accepted: true });
  assert.equal(reads, 0);
});

test("an in-flight call uses the diagnostics store current when its error result is processed", async () => {
  const started = Promise.withResolvers();
  const completed = Promise.withResolvers();
  const saved = [];
  const input = {
    definitions: [defaultDefinition], limits: { ...limitsFixture, diagnostic_inline_bytes: 1 },
    upstream: { async listTools() { return [cases.tool]; }, async callTool() { started.resolve(); return completed.promise; }, async close() {} },
    diagnostics: { async save() { saved.push("original"); return "/original.json"; } },
  };
  const gateway = createGateway(input);
  const description = await describe(gateway);
  const pending = gateway.execute(callRequest(description));
  await started.promise;
  input.diagnostics = { async save() { saved.push("current"); return "/current.json"; } };
  completed.resolve({ isError: true, content: [{ type: "text", text: "A fixture failure." }] });
  const reply = await pending;
  assert.deepEqual(saved, ["current"]);
  assert.equal(reply.diagnostic_file, "/current.json");
});
