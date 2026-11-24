import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { apiOperationsServer, createApiOperationsServer } from "../dist/src/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { fakeService } from "./support/service.mjs";
import { catalogConfig, executionConfig } from "@spotultra/server-core";

const read = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const configured = (await read("../config/tools.json")).tools;
const reference = await read("../config/server/schema.json");
const owners = {
  catalog: catalogConfig.limits,
  projection: executionConfig.settings.limits.projection,
  planning: await read("../config/planning/limits.json"),
};

function references(node, path = [], found = []) {
  if (Array.isArray(node)) node.forEach((member, index) => references(member, [...path, index], found));
  else if (node !== null && typeof node === "object") {
    const keys = Object.keys(node);
    if (keys.length === 1 && keys[0] === reference.limit_reference) found.push({ path, address: node[reference.limit_reference] });
    else for (const key of keys) references(node[key], [...path, key], found);
  }
  return found;
}

const at = (node, path) => path.reduce((current, key) => current?.[key], node);

async function listed(t, api) {
  const server = createApiOperationsServer(api);
  const client = new Client({ name: "schema-test", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return (await client.listTools()).tools;
}

async function reply(call) {
  try { const result = await call(); return result.code ?? result.error?.code; }
  catch (error) { return error.code ?? error.message; }
}

test("the declared catalog search names a configured tool and one of that tool's inputs", () => {
  const declared = apiOperationsServer.search_tool;
  assert.ok(declared);
  const tool = configured.find((entry) => entry.name === declared.name);
  assert.ok(tool, declared.name);
  assert.ok(Object.hasOwn(tool.input_schema.properties, declared.query_argument), declared.query_argument);
});

test("every limit a tool schema names is advertised as the number its owner holds, and no listed schema keeps a name in place of a number", async (t) => {
  const tools = await listed(t, await corpusRuntime(t, fakeService()));
  assert.deepEqual(tools.map((tool) => tool.name), configured.map((tool) => tool.name));
  let stated = 0;
  for (const tool of configured) {
    const advertised = tools.find((candidate) => candidate.name === tool.name).inputSchema;
    assert.ok(!JSON.stringify(advertised).includes(reference.limit_reference), tool.name);
    for (const { path, address } of references(tool.input_schema)) {
      const [owner, name] = address.split(reference.owner_separator);
      assert.equal(typeof owners[owner]?.[name], "number", `${tool.name} ${address}`);
      assert.equal(at(advertised, path), owners[owner][name], `${tool.name} ${path.join(".")}`);
      stated += 1;
    }
  }
  assert.ok(stated >= 20, `${stated} limits are stated by name`);
});

test("every range a tool advertises is the range its handler enforces: the edges are taken and one step beyond is refused", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const tools = await listed(t, api);
  const schemaOf = (name) => tools.find((tool) => tool.name === name).inputSchema;
  const id = "fabric/106";
  const form = await operationHandlers.operation_form(api, { id });
  const base = { id, operation_sha256: form.operation_sha256, input: {} };
  const saved = await operationHandlers.operation_call(api, base, signal);
  const goal = { operations: [id], need: { said: "list them" } };
  const requests = {
    operation_search: (extra) => operationHandlers.operation_search(api, { query: "workspace", ...extra }, signal),
    operation_call: (extra) => operationHandlers.operation_call(api, { ...base, ...extra }, signal),
    operation_send: (extra) => operationHandlers.operation_send(api, { ...base, ...extra }, signal),
    operation_compose: (extra) => operationHandlers.operation_compose(api, { ...base, ...extra }, signal),
    operation_result: (extra) => operationHandlers.operation_result(api, { result: saved.result, ...extra }, signal),
    operation_plan: (extra) => operationHandlers.operation_plan(api, { goal: { ...goal, ...extra.goal }, answers: {} }),
  };
  const probed = [];
  for (const [name, request] of Object.entries(requests)) {
    const schema = schemaOf(name);
    for (const [property, declared] of Object.entries(schema.properties)) {
      if (declared.type === "integer") {
        assert.ok(Number.isSafeInteger(declared.minimum), `${name}.${property} states its minimum`);
        const refused = await reply(() => request({ [property]: declared.minimum - 1 }));
        assert.ok(refused !== undefined, `${name}.${property} below its minimum is refused`);
        assert.notEqual(await reply(() => request({ [property]: declared.minimum })), refused, `${name}.${property} at its minimum`);
        const top = declared.maximum ?? Number.MAX_SAFE_INTEGER;
        assert.notEqual(await reply(() => request({ [property]: top })), refused, `${name}.${property} at ${top}`);
        if (declared.maximum !== undefined) assert.equal(await reply(() => request({ [property]: declared.maximum + 1 })), refused, `${name}.${property} above its maximum`);
        probed.push(`${name}.${property}`);
      }
      if (declared.type === "array" && declared.maxItems !== undefined && declared.items?.maxLength !== undefined) {
        const paths = (count) => Array.from({ length: count }, (_, index) => `response:member${index}`);
        const refused = await reply(() => request({ [property]: paths(declared.maxItems + 1) }));
        assert.ok(refused !== undefined, `${name}.${property} with one item too many is refused`);
        assert.notEqual(await reply(() => request({ [property]: paths(declared.maxItems) })), refused, `${name}.${property} at its most items`);
        assert.equal(await reply(() => request({ [property]: ["response:".padEnd(declared.items.maxLength + 1, "x")] })), refused, `${name}.${property} with an item one character too long`);
        assert.notEqual(await reply(() => request({ [property]: ["response:".padEnd(declared.items.maxLength, "x")] })), refused, `${name}.${property} at its longest item`);
        probed.push(`${name}.${property}`);
      }
    }
  }
  const sized = tools.filter((tool) => Object.values(tool.inputSchema.properties ?? {}).some((declared) => declared.type === "integer")).map((tool) => tool.name);
  assert.deepEqual(sized.filter((name) => !probed.some((entry) => entry.startsWith(`${name}.`))), ["operation_run"], "a run applies its size inputs per step, so its schema states no single range");
  const operations = schemaOf("operation_plan").properties.goal.properties.operations;
  const many = (count) => ({ goal: { operations: Array.from({ length: count }, () => id) } });
  const tooMany = await reply(() => requests.operation_plan(many(operations.maxItems + 1)));
  assert.ok(tooMany !== undefined);
  assert.notEqual(await reply(() => requests.operation_plan(many(operations.maxItems))), tooMany);
  const said = schemaOf("operation_plan").properties.goal.properties.need.properties.said;
  const words = (length) => ({ goal: { need: { said: "".padEnd(length, "x") } } });
  const tooLong = await reply(() => requests.operation_plan(words(said.maxLength + 1)));
  assert.ok(tooLong !== undefined);
  assert.equal(await reply(() => requests.operation_plan(words(said.maxLength))), undefined);
  assert.deepEqual(probed, [
    "operation_search.offset", "operation_search.limit",
    "operation_call.max_items", "operation_call.select", "operation_call.max_bytes",
    "operation_send.select", "operation_send.max_items", "operation_send.max_bytes",
    "operation_compose.select", "operation_compose.max_items", "operation_compose.max_bytes",
    "operation_result.select", "operation_result.offset", "operation_result.max_items", "operation_result.max_bytes",
  ]);
});
