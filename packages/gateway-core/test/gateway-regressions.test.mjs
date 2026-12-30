import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { callSent, createGateway, GatewayError, notStarted } from "@spotultra/gateway-core";
import { assertJson } from "../dist/contracts/json.js";
import { violationsOf } from "../../../test/support/argument-violations.mjs";

import limitsFixture from "./fixtures/limits.json" with { type: "json" };
import definitions from "./fixtures/catalog.json" with { type: "json" };

const cases = JSON.parse(await readFile(new URL("./fixtures/gateway-cases.json", import.meta.url), "utf8"));
const defaultDefinition = definitions.find((entry) => entry.context.length === 0);
const itemDefinition = definitions.find((entry) => entry.id === "fixture/item");

function fixture({ definitions = [defaultDefinition], tools = [cases.tool], listTools, callTool, directory, serverInstructions } = {}) {
  const requests = { lists: [], calls: [] };
  const upstream = {
    ...(serverInstructions === undefined ? {} : { serverInstructions }),
    async listTools(target, signal) {
      requests.lists.push({ target, signal });
      return listTools ? listTools(target, signal) : structuredClone(tools);
    },
    async callTool(target, name, input, signal, definition) {
      requests.calls.push({ target, name, input, signal, definition });
      return callTool ? callTool(target, name, input, signal, definition) : textResult({ accepted: true });
    },
    async close() {},
  };
  return { gateway: createGateway({ definitions, limits: limitsFixture, upstream, ...(directory === undefined ? {} : { directory }) }), requests };
}

function target(definition = defaultDefinition) {
  return { server_id: definition.id, tool: cases.tool.name };
}

function callRequest(description, argumentsValue = cases.valid_arguments, extra = {}) {
  return {
    server_id: description.server_id,
    tool: description.tool,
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

const routing = JSON.parse(await readFile(new URL("../config/routing/gateway.json", import.meta.url), "utf8"));
const contractsJson = JSON.parse(await readFile(new URL("../config/contracts/json.json", import.meta.url), "utf8"));
const formerReplyLimit = 256 * 1024;
const assertDepth = (value, depth) => assertJson(value, Number.MAX_SAFE_INTEGER, depth, routing.catalog_search_kind);
const position = { type: ["string", "null"] };
const searchTool = {
  name: "catalog_lookup",
  description: "Look up catalog entries.",
  inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { dimensions: { type: "array", minItems: 7, maxItems: 7, items: false, prefixItems: [position, { type: ["string", "null"], maxLength: 32 }, position, position, position, position, position] } }, additionalProperties: false },
  annotations: { readOnlyHint: true },
};
const searching = { ...defaultDefinition, search_tool: { name: searchTool.name, dimensions_argument: "dimensions" } };
const textResult = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });
const accepted = { isError: false, ...textResult({ accepted: true }) };
const entries = ["list", "entries", "whole", null, "tenant", null, "user"];
const catalogRequest = (extra = {}) => ({ dimensions: entries, ...extra });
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

test("operations searches the server that declares an operations search and is refused when none does", async () => {
  const { gateway } = catalogFixture();
  const reply = await gateway.operations(catalogRequest());
  assert.deepEqual(reply, { kind: "operation_search", server_id: searching.id, tool: searchTool.name, result: { operations: ["one"] } });
  await rejectsCode(catalogFixture({ definition: defaultDefinition }).gateway.operations(catalogRequest()), "operations_unavailable");
});

test("a catalog search calls the declared tool once with the dimensions and embeds its parsed answer, preferring structured content", async () => {
  const { gateway, requests } = catalogFixture();
  const reply = await gateway.operations(catalogRequest());
  assert.equal(requests.calls.length, 1);
  assert.equal(requests.calls[0].name, searchTool.name);
  assert.deepEqual(requests.calls[0].input, { dimensions: entries });
  assert.deepEqual(part(reply), { tool: searchTool.name, result: { operations: ["one"] } });
  const structured = catalogFixture({ callTool: () => ({ structuredContent: { preferred: true }, ...textResult({ preferred: false }) }) });
  const preferred = await structured.gateway.operations(catalogRequest());
  assert.deepEqual(part(preferred), { tool: searchTool.name, result: { preferred: true } });
  const plain = catalogFixture({ callTool: () => textResult("plain words") });
  assert.deepEqual(part(await plain.gateway.operations(catalogRequest())), { tool: searchTool.name, result: "plain words" });
});

test("operations needs at least one of dimensions, path, domain or method, refuses a blank filter or dimensions that are not a list, and accepts no search fields", async () => {
  const { gateway, requests } = catalogFixture();
  for (const request of [{}, { limit: 5 }, catalogRequest({ dimensions: "list reports" }), catalogRequest({ dimensions: { action: "list" } }), catalogRequest({ path: "" }), catalogRequest({ server: "x" })]) {
    await rejectsCode(gateway.operations(request), "invalid_request");
  }
  assert.equal(requests.calls.length, 0);
});

test("the gateway's execute takes no operations search fields and names the fields it accepts", async () => {
  const { gateway, requests } = catalogFixture();
  const error = await gateway.execute(catalogRequest()).then(() => undefined, (caught) => caught);
  assert.equal(error?.code, "invalid_request");
  assert.deepEqual(error.details, { field: "dimensions", accepted_fields: ["server_id", "tool", "arguments", "context"] });
  assert.equal(requests.calls.length, 0);
});

const filteringTool = {
  ...searchTool,
  inputSchema: { type: "object", properties: { dimensions: { type: "array" }, offset: { type: "integer" }, limit: { type: "integer" }, path: { type: "string" }, domain: { type: "string" }, method: { type: "string" } }, additionalProperties: false },
};
const filtering = { ...defaultDefinition, search_tool: { name: filteringTool.name, dimensions_argument: "dimensions", limit_argument: "limit", offset_argument: "offset", filter_arguments: { path: "path", domain: "domain", method: "method" } } };

test("operations forwards path, domain, method, offset and limit to the declared search, with or without dimensions", async () => {
  const { gateway, requests } = catalogFixture({ definition: filtering, tools: [cases.tool, filteringTool] });
  await gateway.operations({ method: "GET", path: "/v1/workspaces/{}/reports" });
  await gateway.operations({ dimensions: entries, domain: "semantic models", offset: 20, limit: 10 });
  assert.deepEqual(requests.calls.map((call) => call.input), [
    { method: "GET", path: "/v1/workspaces/{}/reports" },
    { dimensions: entries, domain: "semantic models", offset: 20, limit: 10 },
  ]);
});

test("a field the declared search does not take is reported and nothing is searched", async () => {
  const { gateway, requests } = catalogFixture();
  for (const [request, field] of [[{ path: "/v1/items" }, "path"], [catalogRequest({ offset: 1 }), "offset"]]) {
    const reply = await gateway.operations(request);
    assertCatalogError(reply, routing.codes.operations_argument_unsupported);
    assert.deepEqual(part(reply).error.details, { field });
  }
  assert.equal(requests.calls.length, 0);
});

test("a failed catalog search keeps the tool list and reports its error without automatic retry", async () => {
  const refusal = { error: { code: "words_unknown" } };
  const failed = await catalogFixture({ callTool: () => ({ isError: true, ...textResult(refusal) }) }).gateway.operations(catalogRequest());
  assertCatalogError(failed, routing.codes.catalog_search_failed);
  assert.deepEqual(part(failed).error.details, refusal);
  const thrown = await catalogFixture({ callTool: () => { throw new Error("Connection reset."); } }).gateway.operations(catalogRequest());
  assertCatalogError(thrown, "upstream_unavailable");
  const gatewayError = await catalogFixture({ callTool: () => { throw new GatewayError("upstream_interaction_required", "Interaction required."); } }).gateway.operations(catalogRequest());
  assertCatalogError(gatewayError, "upstream_interaction_required");
  const writable = { ...searchTool, annotations: { readOnlyHint: false } };
  const notReadOnly = catalogFixture({ tools: [cases.tool, writable] });
  assertCatalogError(await notReadOnly.gateway.operations(catalogRequest()), routing.codes.catalog_search_refused);
  assert.equal(notReadOnly.requests.calls.length, 0);
  const missing = catalogFixture({ tools: [cases.tool] });
  assertCatalogError(await missing.gateway.operations(catalogRequest()), routing.codes.catalog_search_refused);
  assert.equal(missing.requests.calls.length, 0);
  const invalid = catalogFixture();
  const tooLong = await invalid.gateway.operations(catalogRequest({ dimensions: entries.map((value, index) => index === 1 ? "entries ".repeat(8) : value) }));
  assertCatalogError(tooLong, "arguments_invalid");
  const [limit, ...others] = violationsOf(part(tooLong).error.details);
  assert.deepEqual(others, []);
  assert.equal(part(tooLong).tool, searchTool.name);
  assert.equal(Object.hasOwn(part(tooLong).error.details, "tool"), false);
  assert.deepEqual([limit.path, limit.rule, limit.constraint, limit.accepts], ["/dimensions/1", "maxLength", undefined, searchTool.inputSchema.properties.dimensions.prefixItems[1]]);
  assert.equal(limit.accepts.maxLength, 32);
  assert.equal(JSON.stringify(part(tooLong)).includes("entries"), false);
  assert.equal(invalid.requests.calls.length, 0);
});

test("a large catalog error retains its explanation and redacts credentials", async () => {
  const message = "x".repeat(formerReplyLimit);
  const details = { message, password: "fixture-secret" };
  const { gateway, requests } = catalogFixture({ callTool: () => ({ isError: true, ...textResult(details) }) });
  const reply = await gateway.operations(catalogRequest());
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
  const reply = await catalogFixture({ callTool: () => textResult(nested) }).gateway.operations(catalogRequest());
  assertCatalogError(reply, `${routing.catalog_search_kind}${contractsJson.code_suffixes.too_deep}`);
});

test("a catalog search returns the complete matching answer beyond the former reply limit", async () => {
  const operations = ["€".repeat(formerReplyLimit), "final operation"];
  const { gateway, requests } = catalogFixture({ callTool: () => textResult({ operations }) });
  const reply = await gateway.operations(catalogRequest());
  assert.deepEqual(part(reply), { tool: searchTool.name, result: { operations } });
  assert.equal(requests.calls.length, 1);
});

test("cancellation during the catalog search call is re-raised and no reply is returned", async () => {
  const controller = new AbortController();
  const { gateway, requests } = catalogFixture({ callTool: () => { controller.abort(); throw new Error("Interrupted."); } });
  await rejectsCode(gateway.operations(catalogRequest(), controller.signal), "request_cancelled");
  assert.equal(requests.calls.length, 1);
});

async function callResult(result) {
  const { gateway } = fixture({ callTool: () => structuredClone(result) });
  const description = target();
  return gateway.execute(callRequest(description));
}

const structured = { accepted: true, label: "ready", counts: { done: 2, left: 0 } };
const textBlock = (value) => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) });

test("a successful call's reply content is the upstream content blocks themselves, in order, with no envelope and no second escaping", async () => {
  const answer = { items: [{ id: "a", name: "Sales \"Q1\"" }], total: 1 };
  const text = JSON.stringify(answer);
  const image = { type: "image", data: "AAAA", mimeType: "image/png" };
  const upstream = { content: [{ type: "text", text }, image], _meta: { trace: "fixture" } };
  const reply = await callResult(upstream);
  assert.deepEqual(reply, { isError: false, content: upstream.content });
  assert.equal(reply.content[0].text, text);
  assert.deepEqual(JSON.parse(reply.content[0].text), answer);
});

test("a JSON text block is returned without spacing between its values and without needless escapes, and every value, key and number stays as the upstream wrote it", async () => {
  const cases = [
    ['{\n  "Paths": [\n    { "Name": "a b.md", "Size": 1 }\n  ],\r\n\t"Next": null\n}\n', '{"Paths":[{"Name":"a b.md","Size":1}],"Next":null}'],
    ['{ "code": "\\u0060x\\u0060 \\u003Cb\\u003E \\u0022q\\u0022 \\/" }', '{"code":"`x` <b> \\"q\\" /"}'],
    ['{ "id": 12345678901234567890, "rate": 1.0, "far": 1E400, "zero": -0.0 }', '{"id":12345678901234567890,"rate":1.0,"far":1E400,"zero":-0.0}'],
    ['{ "2": "b", "1": "a", "2": "c" }', '{"2":"b","1":"a","2":"c"}'],
    ['{ "text": "  two  spaces\\n\\tand a tab ", "path": "C:\\\\", "half": "\\uD800" }', '{"text":"  two  spaces\\n\\tand a tab ","path":"C:\\\\","half":"\\ud800"}'],
    ["[ ]", "[]"],
  ];
  for (const [given, expected] of cases) {
    const { content: [block] } = await callResult({ content: [{ type: "text", text: given, annotations: { audience: ["user"] } }] });
    assert.deepEqual(block, { type: "text", text: expected, annotations: { audience: ["user"] } });
    assert.deepEqual(JSON.parse(block.text), JSON.parse(given));
  }
});

test("a list the server's definition names for a tool is returned as a table: a field all entries share stands once beside columns and rows, and expanding it gives the list back", async () => {
  const definition = { ...defaultDefinition, tables: { [cases.tool.name]: ["Files"] } };
  const reply = async (value) => {
    const { gateway } = fixture({ definitions: [definition], callTool: () => ({ content: [textBlock(value)] }) });
    return (await gateway.execute(callRequest(target()))).content[0].text;
  };
  const files = [{ Name: "a.md", Size: 1, Tag: null, Owner: "one" }, { Name: "b.md", Size: 2, Tag: "x", Owner: "one" }];
  const others = [{ Name: "a" }, { Name: "b" }];
  const shown = JSON.parse(await reply(JSON.stringify({ Files: files, Others: others, Next: null }, null, 2)));
  assert.deepEqual(shown, { Files: { Owner: "one", columns: ["Name", "Size", "Tag"], rows: [["a.md", 1, null], ["b.md", 2, "x"]] }, Others: others, Next: null });
  const { columns, rows, ...shared } = shown.Files;
  assert.deepEqual(rows.map((row) => ({ ...Object.fromEntries(columns.map((column, index) => [column, row[index]])), ...shared })), files);
  for (const kept of [
    { Files: [] }, { Files: files.slice(0, 1) }, { Files: [files[0], { Name: "b.md" }] }, { Files: [{ Name: "a" }] }, { Files: [{ rows: 1 }, { rows: 2 }] }, { Files: ["a", "b"] }, { Files: "a" }, { Others: others }, files,
  ]) assert.equal(await reply(kept), JSON.stringify(kept));
  const uneven = [{ Name: "a.md", Kind: "file", Place: { id: 1 } }, { Name: "b.md", Kind: "file" }, { Name: "c.md", Kind: "file", Label: "x" }, { Name: "d.md", Kind: "file" }];
  const filled = JSON.parse(await reply({ Files: uneven })).Files;
  assert.deepEqual(filled, { Kind: "file", columns: ["Name", "Place", "Label"], rows: [["a.md", { id: 1 }, null], ["b.md", null, null], ["c.md", null, "x"], ["d.md", null, null]] });
  assert.deepEqual(filled.rows.map((row) => ({ Kind: filled.Kind, ...Object.fromEntries(filled.columns.map((column, index) => [column, row[index]]).filter(([, cell]) => cell !== null)) })), uneven);
  const place = (id) => ({ site: { id, name: `The site numbered ${id}` } });
  const placed = [{ Name: "a", Place: place(1) }, { Name: "b", Place: place(2) }, { Name: "c" }, { Name: "d", Place: place(1) }, { Name: "e", Place: place(1) }];
  const pointed = JSON.parse(await reply({ Files: placed })).Files;
  assert.deepEqual(pointed, { columns: ["Name", "Place"], keyed: { Place: { 1: place(1), 2: place(2) } }, rows: [["a", 1], ["b", 2], ["c", null], ["d", 1], ["e", 1]] });
  assert.deepEqual(pointed.rows.map(([Name, key]) => ({ Name, ...(key === null ? {} : { Place: pointed.keyed.Place[key] }) })), placed);
  const mixed = [{ Name: "a", Place: place(1) }, { Name: "b", Place: place(1) }, { Name: "c", Place: 1 }];
  assert.deepEqual(JSON.parse(await reply({ Files: mixed })).Files, { columns: ["Name", "Place"], rows: [["a", place(1)], ["b", place(1)], ["c", 1]] });
  const ambiguous = [...uneven, { Name: "e.md", Kind: "file", Label: null }];
  assert.equal(await reply({ Files: ambiguous }), JSON.stringify({ Files: ambiguous }));
  const exact = '{"Files":[{"Size":12345678901234567890},{"Size":1.0}]}';
  assert.equal(await reply(exact), exact);
  assert.equal((await callResult({ content: [textBlock({ Files: files })] })).content[0].text, JSON.stringify({ Files: files }));
});

test("text that is not a JSON object or list, and content that is not text, is returned as the upstream wrote it", async () => {
  const content = [textBlock("# Title\n\n  indented"), textBlock('{ "cut": '), textBlock(' "a  b" '), textBlock("  12  "), textBlock('{ "a": 1 }\nRequestId: fixture'), { type: "image", data: "AAAA", mimeType: "image/png" }, { type: "resource", resource: { uri: "fabric://a.json", text: '{ "a": 1 }' } }];
  assert.deepEqual(await callResult({ content }), { isError: false, content });
});

test("a JSON text block with millions of escapes in one value is returned whole", async () => {
  const given = `{ "value": "${"\\u0060\\n".repeat(5_000_000)}" }`;
  const { content: [{ text }] } = await callResult({ content: [textBlock(given)] });
  assert.ok(text === `{"value":"${"`\\n".repeat(5_000_000)}"}`);
});

test("a call result with any text block that is the exact JSON copy of structuredContent, in any key order, is returned as its upstream blocks alone", async () => {
  const restated = [
    { structuredContent: structured, content: [textBlock(structured)] },
    { structuredContent: structured, content: [textBlock({ counts: { left: 0, done: 2 }, label: "ready", accepted: true })] },
    { structuredContent: structured, content: [textBlock(structured), textBlock(structured)] },
    { structuredContent: structured, content: [{ ...textBlock(structured), annotations: { audience: ["user"] } }] },
    { structuredContent: structured, content: [textBlock("RequestId: fixture"), textBlock(structured), { type: "image", data: "AAAA", mimeType: "image/png" }] },
  ];
  for (const result of restated) assert.deepEqual(await callResult(result), { isError: false, content: result.content });
});

test("an upstream error whose text restates structuredContent is returned as its content blocks alone, with isError", async () => {
  const failure = { error: { code: "not_found", message: "The item was not found." } };
  const result = { isError: true, structuredContent: failure, content: [textBlock(failure)] };
  assert.deepEqual(await callResult(result), { isError: true, content: result.content });
});

test("a call result whose content does not restate structuredContent keeps the upstream blocks and adds structuredContent as one more text block", async () => {
  const added = [
    { structuredContent: structured, content: [textBlock({ ...structured, label: "not ready" })] },
    { structuredContent: structured, content: [textBlock("not json")] },
    { structuredContent: structured, content: [textBlock({ accepted: true }), { type: "image", data: "AAAA", mimeType: "image/png" }] },
    { structuredContent: structured, content: [] },
  ];
  for (const result of added) assert.deepEqual(await callResult(result), { isError: false, content: [...result.content, textBlock(structured)] });
  const plain = { content: [textBlock(structured)] };
  assert.deepEqual(await callResult(plain), { isError: false, content: plain.content });
  assert.deepEqual(await callResult({}), { isError: false, content: [] });
});

test("a catalog search passes the request's limit on only when the server declares a limit argument", async () => {
  const limited = { ...searching, search_tool: { ...searching.search_tool, limit_argument: "limit" } };
  const limitedTool = { ...searchTool, inputSchema: { ...searchTool.inputSchema, properties: { ...searchTool.inputSchema.properties, limit: { type: "integer", minimum: 1 } } } };
  const declared = catalogFixture({ definition: limited, tools: [cases.tool, limitedTool] });
  await declared.gateway.operations(catalogRequest({ limit: 3 }));
  await declared.gateway.operations(catalogRequest());
  assert.deepEqual(declared.requests.calls.map((call) => call.input), [{ dimensions: entries, limit: 3 }, { dimensions: entries }]);
  const undeclared = catalogFixture();
  await undeclared.gateway.operations(catalogRequest({ limit: 3 }));
  assert.deepEqual(undeclared.requests.calls.map((call) => call.input), [{ dimensions: entries }]);
});

test("a valid call lists the catalog and executes exactly once with the tool's current definition", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ listTools: () => [reverseKeys(cases.tool)] });
  const description = target();
  const request = callRequest(description);
  const reply = await gateway.execute(request, controller.signal);
  assert.deepEqual(reply, accepted);
  assert.equal(requests.lists.length, 1);
  assert.equal(requests.calls.length, 1);
  const call = requests.calls[0];
  assert.equal(call.name, cases.tool.name);
  assert.deepEqual(call.input, cases.valid_arguments);
  assert.deepEqual(call.definition, cases.tool);
  assert.equal(call.signal, controller.signal);
  assert.equal(call.target.connection_key, requests.lists[0].target.connection_key);
  assert.deepEqual(request.arguments, cases.valid_arguments);
});

test("argument validation does not add upstream defaults", async () => {
  const { gateway, requests } = fixture();
  const description = target();
  const input = { label: "reviewed" };
  await gateway.execute(callRequest(description, input));
  assert.deepEqual(requests.calls[0].input, input);
  assert.equal(Object.hasOwn(requests.calls[0].input, "repeat"), false);
});

for (const entry of cases.invalid_arguments) {
  test(`invalid arguments reject ${entry.name} before any call`, async () => {
    const { gateway, requests } = fixture();
    const description = target();
    const request = callRequest(description, entry.value);
    await rejectsCode(gateway.execute(request), "arguments_invalid");
    assert.equal(requests.lists.length, 1);
    assert.equal(requests.calls.length, 0);
    assert.deepEqual(request.arguments, entry.value);
  });
}

test("a tool name the server does not list is refused with the names it lists, so a dynamic tool is found in one call", async () => {
  const listedField = routing.listed_tools_field;
  const dynamic = { ...structuredClone(cases.tool), name: "DataAgent_Sales" };
  const { gateway, requests } = fixture({ tools: [structuredClone(cases.tool), dynamic] });
  await rejectsCode(gateway.execute(callRequest(target(), undefined, { tool: "DataAgent_Finance" })), "tool_not_found", { tool: "DataAgent_Finance", [listedField]: [cases.tool.name, dynamic.name] });
  assert.equal(requests.calls.length, 0);
});

test("read-only and write tools are both called without schema_sha256", async () => {
  const reader = { ...structuredClone(cases.tool), name: "reader", annotations: { readOnlyHint: true } };
  const { gateway, requests } = fixture({ tools: [reader, structuredClone(cases.tool)] });
  for (const name of [reader.name, cases.tool.name]) {
    const result = await gateway.execute({ server_id: defaultDefinition.id, tool: name, arguments: cases.valid_arguments });
    assert.deepEqual(result, accepted);
  }
  assert.deepEqual(requests.calls.map((call) => call.name), [reader.name, cases.tool.name]);
});

test("a tool missing from the catalog cannot execute", async () => {
  const { gateway, requests } = fixture({ listTools: () => [] });
  const description = target();
  await rejectsCode(gateway.execute(callRequest(description)), "tool_not_found");
  assert.equal(requests.calls.length, 0);
});

for (const entry of cases.dialects) {
  test(`${entry.name} validates current arguments without replay`, async () => {
    const tool = { ...structuredClone(cases.tool), inputSchema: entry.schema };
    const { gateway, requests } = fixture({ tools: [tool] });
    const description = target();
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
  const description = target();
  await rejectsCode(gateway.execute(callRequest(description)), "upstream_schema_unsupported");
  assert.equal(requests.calls.length, 0);
});

for (const entry of cases.invalid_context) {
  test(`item context rejects ${entry.name} on a call before contacting an upstream`, async () => {
    const { gateway, requests } = fixture({ definitions: [itemDefinition] });
    const request = { server_id: itemDefinition.id, tool: cases.tool.name, arguments: {}, ...(entry.value === undefined ? {} : { context: entry.value }) };
    await rejectsCode(gateway.execute(request), entry.code, entry.code === "context_required" ? { required_context: itemDefinition.context } : undefined);
    assert.deepEqual(requests, { lists: [], calls: [] });
  });
}

test("context refused by a server names the field, the server and the context it accepts", async () => {
  const context = { ...cases.context, tenantId: cases.context.workspaceId };
  const plain = fixture();
  await rejectsCode(plain.gateway.execute(callRequest(target(), cases.valid_arguments, { context: cases.context })), "context_invalid", { server_id: defaultDefinition.id, field: "workspaceId", accepted_context: [] });
  const item = fixture({ definitions: [itemDefinition] });
  const refused = await item.gateway.execute(callRequest(target(itemDefinition), cases.valid_arguments, { context })).then(() => undefined, (error) => error);
  assert.equal(refused.code, "context_invalid");
  assert.deepEqual(refused.details, { server_id: itemDefinition.id, field: "tenantId", accepted_context: itemDefinition.context });
  assert.notEqual(refused.message, (await plain.gateway.execute(callRequest(target(), cases.valid_arguments, { context: cases.context })).catch((error) => error)).message);
  assert.deepEqual([plain.requests, item.requests], [{ lists: [], calls: [] }, { lists: [], calls: [] }]);
});

test("valid UUID context binds endpoints and isolates item connection keys", async () => {
  const { gateway, requests } = fixture({ definitions: [itemDefinition] });
  const context = Object.fromEntries(Object.entries(cases.context).map(([key, value]) => [key, value.toUpperCase()]));
  const description = target(itemDefinition);
  await gateway.execute(callRequest(description, cases.valid_arguments, { context }));
  const firstTarget = requests.lists[0].target;
  assert.equal(firstTarget.endpoint, itemDefinition.endpoint.replace("{workspaceId}", context.workspaceId).replace("{itemId}", context.itemId));
  assert.equal(requests.calls[0].target.endpoint, firstTarget.endpoint);
  assert.equal(requests.calls[0].target.connection_key, firstTarget.connection_key);
  await gateway.execute(callRequest(description, cases.valid_arguments, { context: { ...context, itemId: cases.other_item_id } }));
  assert.notEqual(requests.lists[1].target.endpoint, firstTarget.endpoint);
  assert.notEqual(requests.lists[1].target.connection_key, firstTarget.connection_key);
});

for (const source of [undefined, "shipped", "user"]) {
  test(`a call to a server of ${source ?? "unknown"} provenance returns only the upstream's reply, without kind, server_id, source or tool`, async () => {
    const definition = { ...structuredClone(defaultDefinition), ...(source === undefined ? {} : { source }) };
    const { gateway } = fixture({ definitions: [definition] });
    const description = target(definition);
    assert.deepEqual(await gateway.execute(callRequest(description)), accepted);
  });
}

test("the gateway sets no size of its own on a request: one past the former 256 KiB ceiling, escaped or not, is served", async () => {
  const { gateway, requests } = fixture();
  for (const label of ["é".repeat(262144), "x\n".repeat(131072)]) {
    const request = callRequest(target(), { label });
    assert.ok(Buffer.byteLength(JSON.stringify(request), "utf8") > 262144);
    assert.deepEqual(await gateway.execute(request), accepted);
  }
  assert.deepEqual(requests.calls.map((call) => call.input.label.length), [262144, 262144]);
});

test("request nesting accepts the configured depth and rejects the next level before discovery", async () => {
  const tool = { ...structuredClone(cases.tool), inputSchema: { type: "object" } };
  const { gateway, requests } = fixture({ tools: [tool] });
  const description = target();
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
  const call = { server_id: defaultDefinition.id, arguments: {} };
  const getter = { ...call };
  Object.defineProperty(getter, "tool", { enumerable: true, get() { getterCalls += 1; return "untrusted"; } });
  const cyclic = { ...call, tool: cases.tool.name };
  cyclic.self = cyclic;
  const inputs = [getter, cyclic, { ...call, tool: undefined }, { ...call, tool: cases.tool.name, arguments: { repeat: Infinity } }, { ...call, tool: cases.tool.name, context: new Date(0) }];
  for (const value of inputs) await rejectsCode(gateway.execute(value), "request_invalid");
  await rejectsCode(gateway.operations({ dimensions: ["list", Infinity, "whole", null, "tenant", null, "user"] }), "request_invalid");
  assert.equal(getterCalls, 0);
  assert.deepEqual(requests, { lists: [], calls: [] });
});

test("invalid request shapes reject before discovery", async () => {
  const { gateway, requests } = fixture();
  const inputs = [
    { mode: "search" },
    { mode: "search", server: defaultDefinition.id },
    { mode: "describe", server_id: defaultDefinition.id, tool: cases.tool.name },
    { tool: cases.tool.name, arguments: {} },
    { server: defaultDefinition.id, tool: cases.tool.name, arguments: {} },
    { server_id: defaultDefinition.id, tool: cases.tool.name, schema_sha256: "unreviewed", arguments: {} },
    { server_id: defaultDefinition.id, tool: cases.tool.name, arguments: [] },
    { mode: "call", server_id: defaultDefinition.id, tool: cases.tool.name },
    { server_id: defaultDefinition.id },
    { server_id: defaultDefinition.id, tool: cases.tool.name, arguments: {}, unexpected: true },
    { server_id: defaultDefinition.id, tool: cases.tool.name, arguments: {}, limit: 1 },
    { server_id: defaultDefinition.id, tool: cases.tool.name, arguments: {}, detail_level: "full" },
  ];
  for (const value of inputs) await rejectsCode(gateway.execute(value), "invalid_request");
  assert.deepEqual(requests, { lists: [], calls: [] });
});

test("a call without arguments sends the tool an empty object, and a tool with required inputs refuses it", async () => {
  const bare = { ...structuredClone(cases.tool), name: "list_things", inputSchema: { type: "object", properties: { page: { type: "string" } } } };
  const { gateway, requests } = fixture({ tools: [bare, structuredClone(cases.tool)] });
  const reply = await gateway.execute({ server_id: defaultDefinition.id, tool: bare.name });
  assert.deepEqual(reply, accepted);
  assert.deepEqual(requests.calls.map((call) => [call.name, call.input]), [[bare.name, {}]]);
  await rejectsCode(gateway.execute({ server_id: defaultDefinition.id, tool: cases.tool.name }), "arguments_invalid");
  assert.equal(requests.calls.length, 1);
});

test("large completed results reach the caller intact after a single call", async () => {
  const result = { content: [textBlock("x".repeat(formerReplyLimit)), textBlock("final record")] };
  const { gateway, requests } = fixture({ callTool: () => result });
  const description = target();
  const reply = await gateway.execute(callRequest(description));
  assert.deepEqual(reply.content, result.content);
  assert.equal(requests.calls.length, 1);
});

test("large descriptions and schemas remain callable", async () => {
  const text = "description ".repeat(Math.ceil(formerReplyLimit / "description ".length));
  const tool = {
    ...cases.tool, description: text,
    inputSchema: { ...cases.tool.inputSchema, description: text },
    outputSchema: { ...cases.tool.outputSchema, description: text },
  };
  const { gateway, requests } = fixture({ tools: [tool] });
  assert.deepEqual(await gateway.execute(callRequest(target())), accepted);
  assert.equal(requests.calls.length, 1);
  assert.deepEqual(requests.calls[0].definition, tool);
});

test("excessively nested completed results retain completion facts", async () => {
  const { gateway, requests } = fixture({ callTool: () => ({ content: [{ type: "resource", resource: nested(limitsFixture.json_max_depth) }] }) });
  const description = target();
  await rejectsCode(gateway.execute(callRequest(description)), "result_too_deep", { upstream_call_completed: true });
  assert.equal(requests.calls.length, 1);
});

test("cancellation after an oversized call result still records upstream completion", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ callTool: () => { controller.abort(); return textResult("x".repeat(formerReplyLimit)); } });
  const description = target();
  await rejectsCode(gateway.execute(callRequest(description), controller.signal), "request_cancelled", { upstream_call_completed: true });
  assert.equal(requests.calls.length, 1);
  assert.equal(requests.lists.length, 1);
});

test("upstream call failures preserve uncertainty and never retry", async () => {
  const { gateway, requests } = fixture({ callTool: () => { throw new Error("The connection closed after submission."); } });
  const description = target();
  await rejectsCode(gateway.execute(callRequest(description)), "upstream_unavailable", { execution_outcome: "not_established" });
  assert.equal(requests.calls.length, 1);
  assert.equal(requests.lists.length, 1);
});

test("typed upstream failures retain their cause while recording an uncertain execution outcome", async () => {
  const { gateway, requests } = fixture({ callTool: () => { throw new GatewayError("upstream_timeout", "A fixture timeout.", { request_id: "fixture-request", execution_outcome: "completed" }); } });
  const description = target();
  await rejectsCode(gateway.execute(callRequest(description)), "upstream_timeout", { request_id: "fixture-request", execution_outcome: "not_established" });
  assert.equal(requests.calls.length, 1);
});

test("a call its upstream never started keeps that fact, so it is not taken for one that was sent", async () => {
  const { gateway } = fixture({ callTool: () => { throw notStarted(new GatewayError("upstream_cancelled", "Cancelled while waiting.", { place: 5 })); } });
  await rejectsCode(gateway.execute(callRequest(target())), "upstream_cancelled", { place: 5, execution_outcome: "not_started" });
  for (const [error, sent] of [[new GatewayError("a", "a"), false], [notStarted(new GatewayError("a", "a")), false], [new GatewayError("a", "a", { execution_outcome: "not_established" }), true], [new GatewayError("a", "a", { upstream_call_completed: true }), true]]) assert.equal(callSent(error), sent);
});

test("cancellation while an upstream call fails records an uncertain execution outcome", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ callTool: () => { controller.abort(); throw new Error("Interrupted after submission."); } });
  const description = target();
  await rejectsCode(gateway.execute(callRequest(description), controller.signal), "request_cancelled", { execution_outcome: "not_established" });
  assert.equal(requests.calls.length, 1);
});

test("an already cancelled request contacts no upstream", async () => {
  const controller = new AbortController();
  controller.abort();
  const { gateway, requests } = fixture();
  await rejectsCode(gateway.execute(callRequest(target()), controller.signal), "request_cancelled");
  assert.deepEqual(requests, { lists: [], calls: [] });
});

test("a large invalid input is refused quickly, with the report cut at the configured number and the rest counted", async () => {
  const toolsConfig = JSON.parse(await readFile(new URL("../config/routing/tools.json", import.meta.url), "utf8")).argument_diagnostics;
  const listTool = { ...cases.tool, inputSchema: { type: "object", properties: { items: { type: "array", items: { type: "string" } } } } };
  const { gateway, requests } = fixture({ tools: [listTool] });
  const description = target();
  const count = 65536;
  const started = performance.now();
  const refused = await gateway.execute(callRequest(description, { items: Array(count).fill(1) })).then(() => undefined, (error) => error);
  const elapsed = performance.now() - started;
  assert.ok(refused instanceof GatewayError);
  assert.equal(refused.code, "arguments_invalid");
  const details = refused.details;
  const violations = violationsOf(details);
  assert.equal(violations.length, toolsConfig.max_violations);
  assert.equal(details.violations_omitted, count - toolsConfig.max_violations);
  assert.equal(details.violations_note, toolsConfig.notes.cut);
  assert.equal(Object.hasOwn(details, "notes"), false);
  assert.deepEqual(violations.slice(0, 2).map((entry) => [entry.path, entry.rule]), [["/items/0", "type"], ["/items/1", "type"]]);
  assert.ok(elapsed < 10000, `${count} invalid items took ${Math.round(elapsed)} ms`);
  assert.equal(requests.calls.length, 0);
});

test("a missing required member names the declared key a supplied key matches except for case, at top level and in a declared object, without repeating the supplied name", async () => {
  const toolsConfig = JSON.parse(await readFile(new URL("../config/routing/tools.json", import.meta.url), "utf8")).argument_diagnostics;
  const keys = { type: "object", properties: { WorkspaceId: { type: "string" }, ItemId: { type: "string" } }, required: ["WorkspaceId", "ItemId"] };
  const keyedTool = { ...cases.tool, inputSchema: { ...keys, properties: { ...keys.properties, target: keys } } };
  const { gateway, requests } = fixture({ tools: [keyedTool] });
  const refused = await gateway.execute(callRequest(target(), { workspaceId: "w", target: { workspaceId: "w" } })).then(() => undefined, (error) => error);
  assert.equal(refused.code, "arguments_invalid");
  const byPath = Object.fromEntries(violationsOf(refused.details).map((entry) => [entry.path, entry]));
  for (const path of ["/WorkspaceId", "/target/WorkspaceId"]) assert.equal(byPath[path].note, toolsConfig.notes.case_variant, path);
  assert.equal(Object.hasOwn(byPath["/ItemId"], "note"), false);
  assert.deepEqual(Object.values(refused.details.notes), [toolsConfig.notes.case_variant]);
  assert.equal(JSON.stringify(refused.details).includes("workspaceId"), false);
  assert.equal(requests.calls.length, 0);
});

test("arguments_invalid states each fact once: one table of violations, the required list and the enum values once, and no echo of the tool", async () => {
  const keys = { type: "object", properties: { WorkspaceId: { type: "string", description: "The workspace." }, ItemId: { type: "string" }, Type: { type: "string", enum: ["Lakehouse", "Notebook"] } }, required: ["WorkspaceId", "ItemId"] };
  const { gateway, requests } = fixture({ tools: [{ ...cases.tool, inputSchema: keys }] });
  const refused = await gateway.execute(callRequest(target(), { Type: "Report" })).then(() => undefined, (error) => error);
  assert.equal(refused.code, "arguments_invalid");
  const toolsConfig = JSON.parse(await readFile(new URL("../config/routing/tools.json", import.meta.url), "utf8"));
  assert.equal(refused.message, toolsConfig.messages.arguments_invalid + toolsConfig.argument_diagnostics.sentence_separator + toolsConfig.argument_diagnostics.references_note);
  assert.match(refused.message, /schema_parts.*JSON Pointer.*notes/u);
  const { violations, schema_parts: parts, ...rest } = refused.details;
  assert.deepEqual(rest, {});
  assert.deepEqual(violations, { columns: ["path", "rule", "constraint", "accepts"], rows: [["/WorkspaceId", "required", "s1", "s2"], ["/ItemId", "required", "s1", "s3"], ["/Type", "enum", "s4", null]] });
  assert.deepEqual(parts, { s1: keys.required, s2: keys.properties.WorkspaceId, s3: keys.properties.ItemId, s4: keys.properties.Type.enum });
  const serialized = JSON.stringify(refused.details);
  for (const fact of ['"Notebook"', '"ItemId"', '"The workspace."']) assert.equal(serialized.split(fact).length, 2, fact);
  assert.equal(requests.calls.length, 0);
});

test("arguments_invalid refers to a schema inside another part by key and JSON Pointer, and leaves out members that accepts.properties lists", async () => {
  const item = { type: "object", properties: { size: { type: "integer" }, "a/b": { type: "string" } }, additionalProperties: false };
  const { gateway, requests } = fixture({ tools: [{ ...cases.tool, inputSchema: { type: "object", properties: { item } } }] });
  const refused = await gateway.execute(callRequest(target(), { item: { size: "x", "a/b": 5, extra: 1 } })).then(() => undefined, (error) => error);
  assert.equal(refused.code, "arguments_invalid");
  const { violations, schema_parts: parts, notes } = refused.details;
  assert.deepEqual(parts, { s1: item });
  assert.deepEqual(violations.rows.map((row) => Object.fromEntries(violations.columns.map((column, index) => [column, row[index]]))).map(({ path, rule, accepts, members }) => [path, rule, accepts, members]),
    [["/item", "additionalProperties", "s1", undefined], ["/item/size", "type", "s1/properties/size", undefined], ["/item/a~1b", "type", "s1/properties/a~1b", undefined]]);
  assert.equal(violations.columns.includes("members"), false);
  assert.equal(Object.keys(notes).length, 1);
  assert.equal(requests.calls.length, 0);
});

test("server_id and tool values ignore case; the upstream gets the tool's own name", async () => {
  const { gateway, requests } = fixture();
  const description = target();
  const result = await gateway.execute(callRequest(description, undefined, { server_id: description.server_id.toUpperCase(), tool: description.tool.toUpperCase() }));
  assert.deepEqual(result, accepted);
  assert.equal(requests.calls[0].target.definition.id, defaultDefinition.id);
  assert.deepEqual(requests.calls.map((call) => call.name), [cases.tool.name]);
});

test("a call naming a tool that differs only by case from two tools is refused with both names, and an exact name still wins", async () => {
  const lower = { ...cases.tool, annotations: { ...cases.tool.annotations, readOnlyHint: true } };
  const upper = { ...lower, name: lower.name.toUpperCase() };
  const { gateway, requests } = fixture({ tools: [lower, upper] });
  const call = (tool) => gateway.execute({ server_id: defaultDefinition.id, tool, arguments: structuredClone(cases.valid_arguments) });
  const mixed = lower.name[0].toUpperCase() + lower.name.slice(1);
  await rejectsCode(call(mixed), "tool_ambiguous", { tool: mixed, matches: [lower.name, upper.name] });
  assert.equal(requests.calls.length, 0);
  await call(upper.name);
  assert.deepEqual(requests.calls.map((entry) => entry.name), [upper.name]);
});

test("typed call failures keep their code and message even when cancellation coincides", async () => {
  const controller = new AbortController();
  const { gateway, requests } = fixture({ callTool: () => {
    controller.abort();
    throw new GatewayError("upstream_timeout", "A fixture timeout.", { request_id: "fixture-request", execution_outcome: "completed" });
  } });
  const description = target();
  await assert.rejects(gateway.execute(callRequest(description), controller.signal), (error) => {
    assert.ok(error instanceof GatewayError);
    assert.equal(error.code, "upstream_timeout");
    assert.equal(error.message, "A fixture timeout.");
    assert.deepEqual(error.details, { request_id: "fixture-request", execution_outcome: "not_established" });
    return true;
  });
  assert.equal(requests.calls.length, 1);
});

test("typed reply-processing failures retain their details and record completion", async () => {
  const result = {};
  Object.defineProperty(result, "content", { get() { throw new GatewayError("fixture_processing", "Cannot process reply.", { request_id: "fixture-request" }); } });
  const { gateway, requests } = fixture({ callTool: () => result });
  const description = target();
  await rejectsCode(gateway.execute(callRequest(description)), "fixture_processing", { request_id: "fixture-request", upstream_call_completed: true });
  assert.equal(requests.calls.length, 1);
});

test("untyped reply-processing failures record completion too", async () => {
  for (const cancelled of [false, true]) {
    const controller = new AbortController();
    const result = {};
    Object.defineProperty(result, "content", { get() {
      if (cancelled) controller.abort();
      throw new Error("Cannot process reply.");
    } });
    const { gateway, requests } = fixture({ callTool: () => result });
    const description = target();
    await assert.rejects(gateway.execute(callRequest(description), controller.signal), (error) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.code, cancelled ? "request_cancelled" : "upstream_unavailable");
      assert.deepEqual(error.details, { upstream_call_completed: true });
      return true;
    });
    assert.equal(requests.calls.length, 1);
  }
});

test("a successful call never accesses the diagnostics service", async () => {
  let reads = 0;
  const input = {
    definitions: [defaultDefinition], limits: limitsFixture,
    upstream: { async listTools() { return [cases.tool]; }, async callTool() { return textResult({ accepted: true }); }, async close() {} },
    get diagnostics() { reads += 1; throw new Error("Diagnostics must not be read on success."); },
  };
  const gateway = createGateway(input);
  const description = target();
  assert.deepEqual(await gateway.execute(callRequest(description)), accepted);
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
  const description = target();
  const pending = gateway.execute(callRequest(description));
  await started.promise;
  input.diagnostics = { async save() { saved.push("current"); return "/current.json"; } };
  completed.resolve({ isError: true, content: [{ type: "text", text: "A fixture failure." }] });
  const reply = await pending;
  assert.deepEqual(saved, ["current"]);
  assert.equal(JSON.parse(reply.content.at(-1).text).diagnostic_file, "/current.json");
});

test("search returns the server directory without contacting any upstream, refuses it unread, and takes no fields", async () => {
  const entries = [{ server_id: "fixture/default", name: "Fixture", when: "Fixture work.", tools: [cases.tool.name] }];
  const read = fixture({ directory: async () => entries });
  assert.deepEqual(await read.gateway.search({}), { kind: "search", servers: entries });
  assert.equal(read.requests.lists.length, 0);
  await rejectsCode(read.gateway.search({ tool: cases.tool.name }), "invalid_request");
  await rejectsCode(fixture({ directory: async () => undefined }).gateway.search({}), "directory_unavailable");
  await rejectsCode(fixture().gateway.search({}), "directory_unavailable");
});

test("operations forwards a dimensions list without coercion and refuses anything but a list", async () => {
  const listTool = { ...searchTool, inputSchema: { type: "object", properties: { dimensions: { type: "array" } }, additionalProperties: false } };
  const { gateway, requests } = catalogFixture({ tools: [cases.tool, listTool] });
  const intent = [" list ", "report", "whole", null, "workspace", null, "user"];
  await gateway.operations({ dimensions: intent });
  assert.deepEqual(requests.calls.map((call) => call.input), [{ dimensions: intent }]);
  for (const dimensions of [{ action: "list" }, 5, null, "  ", "list reports"]) await rejectsCode(gateway.operations({ dimensions }), "invalid_request");
  assert.equal(requests.calls.length, 1);
});

test("a declared search whose schema states the seven positions with prefixItems refuses a list of 8 or 6, a number in the list and an object, and accepts seven values", async () => {
  const { gateway, requests } = catalogFixture();
  for (const dimensions of [[...entries, "extra"], entries.slice(0, 6), entries.map((value, index) => index === 4 ? 5 : value)]) {
    assertCatalogError(await gateway.operations({ dimensions }), "arguments_invalid");
  }
  await rejectsCode(gateway.operations({ dimensions: { action: "list" } }), "invalid_request");
  assert.equal(requests.calls.length, 0);
  await gateway.operations({ dimensions: entries });
  assert.deepEqual(requests.calls.map((call) => call.input), [{ dimensions: entries }]);
});

const describedTools = () => [structuredClone(cases.tool), { name: "DataAgent_Sales", inputSchema: { type: "object", properties: { question: { type: "string", enum: ["a", "b"] } } } }];

test("describe returns the server's live instructions and every tool it lists, with each schema as listed", async () => {
  const asked = [];
  const { gateway, requests } = fixture({ tools: describedTools(), serverInstructions: async (target) => { asked.push(target.definition.id); return "Use the fixture."; } });
  assert.deepEqual(await gateway.describe({ server_id: defaultDefinition.id.toUpperCase() }), { server_id: defaultDefinition.id, instructions: "Use the fixture.", tools: describedTools() });
  assert.deepEqual(asked, [defaultDefinition.id]);
  assert.equal(requests.lists.length, 1);
  assert.equal(requests.calls.length, 0);
});

test("describe leaves instructions out when the server sends none", async () => {
  for (const serverInstructions of [undefined, async () => undefined]) {
    const { gateway } = fixture({ serverInstructions });
    assert.deepEqual(await gateway.describe({ server_id: defaultDefinition.id }), { server_id: defaultDefinition.id, tools: [cases.tool] });
  }
});

test("describe with a tool returns only that tool, by its own name, and asks for no instructions", async () => {
  let instructed = 0;
  const { gateway } = fixture({ tools: describedTools(), serverInstructions: async () => { instructed += 1; return "unused"; } });
  assert.deepEqual(await gateway.describe({ server_id: defaultDefinition.id, tool: "dataagent_sales" }), { server_id: defaultDefinition.id, tool: describedTools()[1] });
  assert.equal(instructed, 0);
});

test("describe refuses an unknown tool with the names the server lists, as a call does", async () => {
  const { gateway } = fixture({ tools: describedTools() });
  const details = { tool: "DataAgent_Finance", [routing.listed_tools_field]: describedTools().map((tool) => tool.name) };
  await rejectsCode(gateway.describe({ server_id: defaultDefinition.id, tool: "DataAgent_Finance" }), "tool_not_found", details);
  await rejectsCode(gateway.execute(callRequest(target(), cases.valid_arguments, { tool: "DataAgent_Finance" })), "tool_not_found", details);
});

test("describe needs server_id, and refuses an unknown server and arguments before contacting any upstream", async () => {
  const { gateway, requests } = fixture();
  await rejectsCode(gateway.describe({}), "invalid_request", { field: "server_id", accepted_fields: ["server_id", "tool", "context"] });
  await rejectsCode(gateway.describe({ tool: cases.tool.name }), "invalid_request");
  await rejectsCode(gateway.describe({ server_id: defaultDefinition.id, arguments: {} }), "invalid_request");
  await rejectsCode(gateway.describe({ server_id: "fixture/none" }), "server_not_found");
  assert.equal(requests.lists.length, 0);
});

for (const entry of cases.invalid_context) {
  test(`describe refuses ${entry.name} on an item server exactly as a call does, before contacting an upstream`, async () => {
    const { gateway, requests } = fixture({ definitions: [itemDefinition] });
    const context = entry.value === undefined ? {} : { context: entry.value };
    const described = await gateway.describe({ server_id: itemDefinition.id, ...context }).then(() => assert.fail("expected a refusal"), (error) => error);
    const called = await gateway.execute({ server_id: itemDefinition.id, tool: cases.tool.name, arguments: {}, ...context }).then(() => assert.fail("expected a refusal"), (error) => error);
    assert.equal(described.code, entry.code);
    assert.deepEqual([described.code, described.message, described.details], [called.code, called.message, called.details]);
    assert.deepEqual(requests, { lists: [], calls: [] });
  });
}

test("describe on an item server with its context lists the tools at that item's endpoint", async () => {
  const { gateway, requests } = fixture({ definitions: [itemDefinition] });
  const described = await gateway.describe({ server_id: itemDefinition.id, context: cases.context });
  assert.deepEqual(described.tools, [cases.tool]);
  assert.equal(requests.lists[0].target.endpoint, itemDefinition.endpoint.replace("{workspaceId}", cases.context.workspaceId).replace("{itemId}", cases.context.itemId));
});

test("describe reports an upstream that cannot list its tools or send its instructions as unavailable, as a call does", async () => {
  const listing = fixture({ listTools: async () => { throw new Error("synthetic-private-failure"); } });
  await rejectsCode(listing.gateway.describe({ server_id: defaultDefinition.id }), "upstream_unavailable");
  const instructing = fixture({ serverInstructions: async () => { throw new Error("synthetic-private-failure"); } });
  await rejectsCode(instructing.gateway.describe({ server_id: defaultDefinition.id }), "upstream_unavailable");
});
