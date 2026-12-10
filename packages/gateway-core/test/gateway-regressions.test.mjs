import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertJson, createGateway, GatewayError } from "@spotultra/gateway-core";

import limitsFixture from "./fixtures/limits.json" with { type: "json" };
import definitions from "./fixtures/catalog.json" with { type: "json" };

const cases = JSON.parse(await readFile(new URL("./fixtures/gateway-cases.json", import.meta.url), "utf8"));
const defaultDefinition = definitions.find((entry) => entry.context.length === 0);
const itemDefinition = definitions.find((entry) => entry.id === "fixture/item");

function fixture({ definitions = [defaultDefinition], tools = [cases.tool], limits = limitsFixture, listTools, callTool } = {}) {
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
    async close() {},
  };
  return { gateway: createGateway({ definitions, limits, upstream }), requests };
}

function descriptionRequest(definition = defaultDefinition, extra = {}) {
  return { mode: "describe", server_id: definition.id, tool: cases.tool.name, ...extra };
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

test("offline server discovery uses supplied catalog data without touching the upstream", async () => {
  const { gateway, requests } = fixture({
    definitions: definitions,
    listTools: () => { throw new Error("Offline discovery contacted an upstream."); },
    callTool: () => { throw new Error("Offline discovery called a tool."); },
  });
  const reply = await gateway.execute({ mode: "search" });
  assert.equal(reply.kind, "server_search");
  assert.deepEqual(Object.keys(reply), ["kind", "items"]);
  assert.deepEqual(reply.items.map((entry) => entry.server_id), definitions.map((entry) => entry.id));
  assert.deepEqual(reply.items[0].required_context, defaultDefinition.context);
  assert.deepEqual(reply.items[0].requirements, defaultDefinition.requirements);
  assert.deepEqual(requests, { lists: [], calls: [] });
});

test("a query does not filter servers or tools and contacts no upstream for the server list", async () => {
  const { gateway, requests } = fixture({ definitions: definitions });
  const reply = await gateway.execute({ mode: "search", query: "ＰＯＷＥＲ ＢＩ authoring" });
  assert.equal(reply.items.length, definitions.length);
  const tools = await gateway.execute({ mode: "search", server_id: defaultDefinition.id, query: "zzzqqq" });
  assert.equal(tools.items.length, 1);
  assert.equal(requests.lists.length, 1);
});

test("selected-server discovery returns bounded summaries and contacts only the selected target", async () => {
  const tool = { ...structuredClone(cases.tool), description: "x".repeat(limitsFixture.summary_chars + 1) };
  const { gateway, requests } = fixture({ definitions: definitions, tools: [tool] });
  const reply = await gateway.execute({ mode: "search", server_id: defaultDefinition.id });
  assert.equal(reply.kind, "tool_search");
  assert.equal(reply.server_id, defaultDefinition.id);
  assert.equal(requests.lists.length, 1);
  assert.equal(requests.lists[0].target.definition.id, defaultDefinition.id);
  assert.equal(requests.lists[0].target.endpoint, defaultDefinition.endpoint);
  assert.deepEqual(reply.items, [{ tool: tool.name, title: tool.title, description: tool.description.slice(0, limitsFixture.summary_chars), description_truncated: true, annotations: tool.annotations }]);
  assert.equal(Object.hasOwn(reply.items[0], "inputSchema"), false);
  assert.equal(Object.hasOwn(reply.items[0], "outputSchema"), false);
  assert.equal(requests.calls.length, 0);
});

const routing = JSON.parse(await readFile(new URL("../config/routing/gateway.json", import.meta.url), "utf8"));
const contractsJson = JSON.parse(await readFile(new URL("../config/contracts/json.json", import.meta.url), "utf8"));
const member = routing.catalog_search_member;
const formerReplyLimit = 256 * 1024;
const memberOverhead = Buffer.byteLength(JSON.stringify(member) + contractsJson.canonical.key_separator + contractsJson.canonical.item_separator, contractsJson.encoding);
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
const catalogRequest = (extra = {}) => ({ mode: "search", server_id: defaultDefinition.id, query: "entries", ...extra });

function catalogFixture({ definition = searching, tools = [cases.tool, searchTool], callTool = () => textResult({ operations: ["one"] }) } = {}) {
  return fixture({ definitions: [definition], tools, callTool });
}

function assertCatalogError(reply, code) {
  assert.equal(reply.kind, "tool_search");
  assert.ok(Array.isArray(reply.items));
  assert.equal(reply[member].tool, searchTool.name);
  assert.equal(reply[member].error.code, code);
  assert.equal(reply[member].error.automatic_retry, false);
  assert.equal(Object.hasOwn(reply[member], "result"), false);
}

test("a catalog search adds exactly its member and the member key to an otherwise identical tool search reply", async () => {
  const callTool = () => textResult({ operations: ["one", "two"], total: 2 });
  const { gateway: withSearch } = fixture({ definitions: [searching], tools: [cases.tool, searchTool], callTool });
  const { gateway: without } = fixture({ definitions: [defaultDefinition], tools: [cases.tool, searchTool], callTool });
  const a = await withSearch.execute(catalogRequest());
  const b = await without.execute(catalogRequest());
  const { [member]: part, ...rest } = a;
  assert.ok(part);
  assert.deepEqual(rest, b);
  assert.equal(bytes(a) - bytes(b), bytes(part) + memberOverhead);
});

test("a catalog search calls the declared tool once with the query and embeds its parsed answer, preferring structured content", async () => {
  const { gateway, requests } = catalogFixture();
  const reply = await gateway.execute(catalogRequest());
  assert.equal(requests.calls.length, 1);
  assert.equal(requests.calls[0].name, searchTool.name);
  assert.deepEqual(requests.calls[0].input, { query: "entries" });
  assert.deepEqual(reply[member], { tool: searchTool.name, result: { operations: ["one"] } });
  const structured = catalogFixture({ callTool: () => ({ structuredContent: { preferred: true }, ...textResult({ preferred: false }) }) });
  const preferred = await structured.gateway.execute(catalogRequest());
  assert.deepEqual(preferred[member], { tool: searchTool.name, result: { preferred: true } });
  const plain = catalogFixture({ callTool: () => textResult("plain words") });
  assert.deepEqual((await plain.gateway.execute(catalogRequest()))[member], { tool: searchTool.name, result: "plain words" });
});

test("no catalog search is made without a query, with a blank query or on a server that declares no search tool", async () => {
  for (const [request, definition] of [[catalogRequest({ query: undefined }), searching], [catalogRequest({ query: "   " }), searching], [catalogRequest({ offset: 1 }), searching], [catalogRequest(), defaultDefinition]]) {
    if (request.query === undefined) delete request.query;
    const { gateway, requests } = catalogFixture({ definition });
    const reply = await gateway.execute(request);
    assert.equal(requests.calls.length, 0);
    assert.equal(Object.hasOwn(reply, member), false);
  }
});

test("a failed catalog search keeps the tool list and reports its error without automatic retry", async () => {
  const refusal = { error: { code: "words_unknown" } };
  const failed = await catalogFixture({ callTool: () => ({ isError: true, ...textResult(refusal) }) }).gateway.execute(catalogRequest());
  assertCatalogError(failed, routing.codes.catalog_search_failed);
  assert.deepEqual(failed[member].error.details, refusal);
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
  const [limit, ...others] = tooLong[member].error.details.violations;
  assert.deepEqual(others, []);
  assert.equal(tooLong[member].error.details.tool, searchTool.name);
  assert.deepEqual([limit.path, limit.rule, limit.constraint, limit.accepts], ["/query", "maxLength", 32, searchTool.inputSchema.properties.query]);
  assert.equal(JSON.stringify(tooLong[member]).includes("entries"), false);
  assert.equal(invalid.requests.calls.length, 0);
});

test("a large catalog error retains its explanation and redacts credentials", async () => {
  const message = "x".repeat(formerReplyLimit);
  const details = { message, password: "fixture-secret" };
  const { gateway, requests } = catalogFixture({ callTool: () => ({ isError: true, ...textResult(details) }) });
  const reply = await gateway.execute(catalogRequest());
  assertCatalogError(reply, routing.codes.catalog_search_failed);
  assert.deepEqual(reply[member].error.details, { message, password: "[redacted]" });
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
  assert.deepEqual(reply[member], { tool: searchTool.name, result: { operations } });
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
  const description = await gateway.execute(descriptionRequest());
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

test("a selected-server tool search returns every tool in one reply", async () => {
  const tools = Array.from({ length: 40 }, (_, index) => ({ ...structuredClone(cases.tool), name: `tool_${index}` }));
  const { gateway, requests } = fixture({ tools });
  const reply = await gateway.execute({ mode: "search", server_id: defaultDefinition.id });
  assert.deepEqual(reply.items.map((item) => item.tool), tools.map((tool) => tool.name));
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

test("offset and limit page server and tool searches, with no default page size", async () => {
  const tools = Array.from({ length: 5 }, (_, index) => ({ ...structuredClone(cases.tool), name: `tool_${index}` }));
  const definitions = ["a", "b", "c"].map((name) => ({ ...defaultDefinition, id: `${defaultDefinition.id}-${name}` }));
  const { gateway } = fixture({ tools, definitions });
  const servers = [];
  let offset = 0;
  do {
    const reply = await gateway.execute({ mode: "search", offset, limit: 2 });
    assert.deepEqual([reply.total, reply.offset, reply.limit], [definitions.length, offset, 2]);
    servers.push(...reply.items.map((item) => item.server_id));
    offset = reply.next_offset;
  } while (offset !== null);
  assert.deepEqual(servers, definitions.map((entry) => entry.id));
  const rest = await gateway.execute({ mode: "search", server_id: definitions[0].id, offset: 3 });
  assert.deepEqual(rest.items.map((item) => item.tool), ["tool_3", "tool_4"]);
  assert.deepEqual([rest.total, rest.offset, rest.next_offset, Object.hasOwn(rest, "limit")], [5, 3, null, false]);
  const first = await gateway.execute({ mode: "search", server_id: definitions[0].id, limit: 2 });
  assert.deepEqual([first.items.length, first.next_offset], [2, 2]);
  const past = await gateway.execute({ mode: "search", server_id: definitions[0].id, offset: 10, limit: 2 });
  assert.deepEqual([past.items.length, past.next_offset], [0, null]);
});

test("describe returns one full tool definition and a canonical SHA-256 digest", async () => {
  let tools = [structuredClone(cases.tool), { ...structuredClone(cases.tool), name: "unselected_tool" }];
  const { gateway, requests } = fixture({ listTools: () => tools });
  const first = await gateway.execute(descriptionRequest());
  assert.equal(first.kind, "tool_description");
  assert.equal(first.tool, cases.tool.name);
  assert.deepEqual(first.inputSchema, cases.tool.inputSchema);
  assert.deepEqual(first.outputSchema, cases.tool.outputSchema);
  assert.deepEqual(first.annotations, cases.tool.annotations);
  assert.match(first.schema_sha256, /^[0-9a-f]{64}$/u);
  assert.equal(JSON.stringify(first).includes("unselected_tool"), false);
  tools = tools.map(reverseKeys);
  const reordered = await gateway.execute(descriptionRequest());
  assert.equal(reordered.schema_sha256, first.schema_sha256);
  tools[0].inputSchema.required = ["label", "repeat"];
  const changed = await gateway.execute(descriptionRequest());
  assert.notEqual(changed.schema_sha256, first.schema_sha256);
  assert.equal(requests.calls.length, 0);
});

test("valid calls refresh the catalog and execute exactly once with the reviewed definition", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ listTools: (_target, _signal, count) => [count === 1 ? structuredClone(cases.tool) : reverseKeys(cases.tool)] });
  const description = await gateway.execute(descriptionRequest());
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
  const description = await gateway.execute(descriptionRequest());
  const input = { label: "reviewed" };
  await gateway.execute(callRequest(description, input));
  assert.deepEqual(requests.calls[0].input, input);
  assert.equal(Object.hasOwn(requests.calls[0].input, "repeat"), false);
});

for (const entry of cases.invalid_arguments) {
  test(`invalid arguments reject ${entry.name} before any call`, async () => {
    const { gateway, requests } = fixture();
    const description = await gateway.execute(descriptionRequest());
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
    const description = await gateway.execute(descriptionRequest());
    if (change === "inputSchema") current.inputSchema.required.push("repeat");
    if (change === "outputSchema") current.outputSchema.properties.accepted.type = "string";
    if (change === "annotations") current.annotations.destructiveHint = false;
    if (change === "description") current.description += " The behavior changed.";
    const refused = await gateway.execute(callRequest(description));
    assert.equal(requests.lists.length, 2);
    assert.equal(requests.calls.length, 0);
    const refreshed = await gateway.execute(descriptionRequest());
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
  const description = await gateway.execute(descriptionRequest());
  await rejectsCode(gateway.execute(callRequest(description)), "tool_not_found");
  assert.equal(requests.calls.length, 0);
});

for (const entry of cases.dialects) {
  test(`${entry.name} validates current arguments without replay`, async () => {
    const tool = { ...structuredClone(cases.tool), inputSchema: entry.schema };
    const { gateway, requests } = fixture({ tools: [tool] });
    const description = await gateway.execute(descriptionRequest());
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
  const description = await gateway.execute(descriptionRequest());
  await rejectsCode(gateway.execute(callRequest(description)), "upstream_schema_unsupported");
  assert.equal(requests.calls.length, 0);
});

for (const entry of cases.invalid_context) {
  test(`item context rejects ${entry.name} before contacting an upstream`, async () => {
    const { gateway, requests } = fixture({ definitions: [itemDefinition] });
    const request = { mode: "search", server_id: itemDefinition.id, ...(entry.value === undefined ? {} : { context: entry.value }) };
    await rejectsCode(gateway.execute(request), entry.code, entry.code === "context_required" ? { required_context: itemDefinition.context } : undefined);
    assert.deepEqual(requests, { lists: [], calls: [] });
  });
}

test("valid UUID context binds endpoints and isolates item connection keys", async () => {
  const { gateway, requests } = fixture({ definitions: [itemDefinition] });
  const context = Object.fromEntries(Object.entries(cases.context).map(([key, value]) => [key, value.toUpperCase()]));
  const description = await gateway.execute(descriptionRequest(itemDefinition, { context }));
  await gateway.execute(callRequest(description, cases.valid_arguments, { context }));
  const firstTarget = requests.lists[0].target;
  assert.equal(firstTarget.endpoint, itemDefinition.endpoint.replace("{workspaceId}", context.workspaceId).replace("{itemId}", context.itemId));
  assert.equal(requests.calls[0].target.endpoint, firstTarget.endpoint);
  assert.equal(requests.calls[0].target.connection_key, firstTarget.connection_key);
  await gateway.execute({ mode: "search", server_id: itemDefinition.id, context: { ...context, itemId: cases.other_item_id } });
  assert.notEqual(requests.lists[2].target.endpoint, firstTarget.endpoint);
  assert.notEqual(requests.lists[2].target.connection_key, firstTarget.connection_key);
});

for (const source of [undefined, "shipped", "user"]) {
  test(`${source ?? "unknown"} provenance survives each progressive response`, async () => {
    const definition = { ...structuredClone(defaultDefinition), ...(source === undefined ? {} : { source }) };
    const { gateway } = fixture({ definitions: [definition] });
    const offline = await gateway.execute({ mode: "search" });
    const selected = await gateway.execute({ mode: "search", server_id: definition.id });
    const description = await gateway.execute(descriptionRequest(definition));
    const result = await gateway.execute(callRequest(description));
    assert.deepEqual([offline.items[0].source, selected.source, description.source, result.source], Array(4).fill(source ?? "unknown"));
  });
}

test("the gateway sets no size of its own on a request: one past the former 256 KiB ceiling, escaped or not, is served", async () => {
  const { gateway, requests } = fixture();
  for (const query of ["é".repeat(262144), "\n".repeat(262144)]) {
    const request = { mode: "search", query };
    assert.ok(Buffer.byteLength(JSON.stringify(request), "utf8") > 262144);
    assert.equal(Array.isArray((await gateway.execute(request)).items), true);
  }
  assert.equal(requests.lists.length, 0);
});

test("request nesting accepts the configured depth and rejects the next level before discovery", async () => {
  const tool = { ...structuredClone(cases.tool), inputSchema: { type: "object" } };
  const { gateway, requests } = fixture({ tools: [tool] });
  const description = await gateway.execute(descriptionRequest());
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
  Object.defineProperty(getter, "query", { enumerable: true, get() { getterCalls += 1; return "untrusted"; } });
  const cyclic = { mode: "search" };
  cyclic.self = cyclic;
  const inputs = [getter, cyclic, { mode: "search", query: undefined }, { mode: "search", query: Infinity }, { mode: "search", context: new Date(0) }];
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
    { mode: "search", context: cases.context },
    { mode: "describe", server_id: defaultDefinition.id },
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
  const description = await gateway.execute(descriptionRequest());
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
  const found = await gateway.execute({ mode: "search", server_id: defaultDefinition.id });
  assert.equal(found.items[0].tool, tool.name);
  const described = await gateway.execute(descriptionRequest());
  assert.equal(described.description, text);
  assert.deepEqual(described.inputSchema, tool.inputSchema);
  assert.deepEqual(described.outputSchema, tool.outputSchema);
  assert.deepEqual((await gateway.execute(callRequest(described))).result, { accepted: true });
  assert.equal(requests.calls.length, 1);
});

test("excessively nested completed results retain completion facts", async () => {
  const { gateway, requests } = fixture({ callTool: () => ({ body: nested(limitsFixture.json_max_depth) }) });
  const description = await gateway.execute(descriptionRequest());
  await rejectsCode(gateway.execute(callRequest(description)), "result_too_deep", { upstream_call_completed: true });
  assert.equal(requests.calls.length, 1);
});

test("cancellation after an oversized call result still records upstream completion", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ callTool: () => { controller.abort(); return { body: "x".repeat(formerReplyLimit) }; } });
  const description = await gateway.execute(descriptionRequest());
  await rejectsCode(gateway.execute(callRequest(description), controller.signal), "request_cancelled", { upstream_call_completed: true });
  assert.equal(requests.calls.length, 1);
  assert.equal(requests.lists.length, 2);
});

test("upstream call failures preserve uncertainty and never retry", async () => {
  const { gateway, requests } = fixture({ callTool: () => { throw new Error("The connection closed after submission."); } });
  const description = await gateway.execute(descriptionRequest());
  await rejectsCode(gateway.execute(callRequest(description)), "upstream_unavailable", { automatic_retry: false, execution_outcome: "not_established" });
  assert.equal(requests.calls.length, 1);
  assert.equal(requests.lists.length, 2);
});

test("typed upstream failures retain their cause while enforcing no retry and uncertainty", async () => {
  const { gateway, requests } = fixture({ callTool: () => { throw new GatewayError("upstream_timeout", "A fixture timeout.", { request_id: "fixture-request", automatic_retry: true, execution_outcome: "completed" }); } });
  const description = await gateway.execute(descriptionRequest());
  await rejectsCode(gateway.execute(callRequest(description)), "upstream_timeout", { request_id: "fixture-request", automatic_retry: false, execution_outcome: "not_established" });
  assert.equal(requests.calls.length, 1);
});

test("cancellation while an upstream call fails records an uncertain execution outcome", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ callTool: () => { controller.abort(); throw new Error("Interrupted after submission."); } });
  const description = await gateway.execute(descriptionRequest());
  await rejectsCode(gateway.execute(callRequest(description), controller.signal), "request_cancelled", { automatic_retry: false, execution_outcome: "not_established" });
  assert.equal(requests.calls.length, 1);
});

test("an already cancelled request contacts no upstream", async () => {
  const controller = new AbortController();
  controller.abort();
  const { gateway, requests } = fixture();
  await rejectsCode(gateway.execute(descriptionRequest(), controller.signal), "request_cancelled");
  assert.deepEqual(requests, { lists: [], calls: [] });
});

test("a selected discovery failure leaves offline discovery available", async () => {
  const { gateway, requests } = fixture({ definitions: definitions, listTools: () => { throw new Error("Selected fixture upstream is unavailable."); } });
  await rejectsCode(gateway.execute({ mode: "search", server_id: defaultDefinition.id }), "upstream_unavailable");
  const offline = await gateway.execute({ mode: "search" });
  assert.equal(offline.items.length, definitions.length);
  assert.equal(requests.lists.length, 1);
  assert.equal(requests.calls.length, 0);
});

test("a large invalid input is refused quickly, with the report cut at the configured number and the rest counted", async () => {
  const toolsConfig = JSON.parse(await readFile(new URL("../config/routing/tools.json", import.meta.url), "utf8")).argument_diagnostics;
  const listTool = { ...cases.tool, inputSchema: { type: "object", properties: { items: { type: "array", items: { type: "string" } } } } };
  const { gateway, requests } = fixture({ tools: [listTool] });
  const description = await gateway.execute(descriptionRequest());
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
  const description = await gateway.execute(descriptionRequest());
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

test("describe with tools returns each tool's description and digest, the same as describing each alone", async () => {
  const { gateway, requests } = fixture({ tools: [cases.tool, searchTool] });
  const both = await gateway.execute({ mode: "describe", server_id: defaultDefinition.id, tools: [searchTool.name, cases.tool.name] });
  assert.equal(both.kind, "tool_descriptions");
  assert.equal(both.server_id, defaultDefinition.id);
  const alone = await Promise.all([searchTool.name, cases.tool.name].map((tool) => gateway.execute({ mode: "describe", server_id: defaultDefinition.id, tool })));
  assert.deepEqual(both.tools, alone.map(({ kind: _kind, server_id: _server, source: _source, ...rest }) => rest));
  assert.equal(requests.calls.length, 0);
  await rejectsCode(gateway.execute({ mode: "describe", server_id: defaultDefinition.id, tools: [cases.tool.name, "missing"] }), "tool_not_found", { tool: "missing" });
  for (const tools of [[], [""], [cases.tool.name, cases.tool.name], "one"]) {
    await rejectsCode(gateway.execute({ mode: "describe", server_id: defaultDefinition.id, tools }), "invalid_request");
  }
  await rejectsCode(gateway.execute({ mode: "describe", server_id: defaultDefinition.id, tool: cases.tool.name, tools: [cases.tool.name] }), "invalid_request");
  await rejectsCode(gateway.execute({ mode: "describe", server_id: defaultDefinition.id }), "invalid_request");
  await rejectsCode(gateway.execute({ mode: "call", server_id: defaultDefinition.id, tools: [cases.tool.name], arguments: {} }), "invalid_request");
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
  const description = await gateway.execute(descriptionRequest());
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
  const description = await gateway.execute(descriptionRequest());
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
    const description = await gateway.execute(descriptionRequest());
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
  const description = await gateway.execute(descriptionRequest());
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
  const description = await gateway.execute(descriptionRequest());
  const pending = gateway.execute(callRequest(description));
  await started.promise;
  input.diagnostics = { async save() { saved.push("current"); return "/current.json"; } };
  completed.resolve({ isError: true, content: [{ type: "text", text: "A fixture failure." }] });
  const reply = await pending;
  assert.deepEqual(saved, ["current"]);
  assert.equal(reply.diagnostic_file, "/current.json");
});
