import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { apiOperationsServer } from "../dist/src/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { advertisedSchema } from "../dist/src/server/schemas.js";
import { connectApiOperations } from "./support/public-api.mjs";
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
const lists = { dimensions: catalogConfig.search.dimensions };

function references(node, marker, path = [], found = []) {
  if (Array.isArray(node)) node.forEach((member, index) => references(member, marker, [...path, index], found));
  else if (node !== null && typeof node === "object") {
    const keys = Object.keys(node);
    if (keys.length === 1 && keys[0] === marker) found.push({ path, address: node[marker] });
    else for (const key of keys) references(node[key], marker, [...path, key], found);
  }
  return found;
}

const at = (node, path) => path.reduce((current, key) => current?.[key], node);

async function listed(t, api) {
  const client = await connectApiOperations(t, api, { name: "schema-test", version: "0.0.0" });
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
  assert.ok(Object.hasOwn(tool.input_schema.properties, declared.dimensions_argument), declared.dimensions_argument);
  assert.ok(Object.hasOwn(tool.input_schema.properties, declared.limit_argument), declared.limit_argument);
});

test("every limit a tool schema names is advertised as the number its owner holds, and no listed schema keeps a name in place of a number", async (t) => {
  const tools = await listed(t, await corpusRuntime(t, fakeService()));
  assert.deepEqual(tools.map((tool) => tool.name), configured.map((tool) => tool.name));
  let stated = 0;
  for (const tool of configured) {
    const advertised = tools.find((candidate) => candidate.name === tool.name).inputSchema;
    assert.ok(!JSON.stringify(advertised).includes(reference.limit_reference), tool.name);
    for (const { path, address } of references(tool.input_schema, reference.limit_reference)) {
      const [owner, name] = address.split(reference.owner_separator);
      assert.equal(typeof owners[owner]?.[name], "number", `${tool.name} ${address}`);
      assert.equal(at(advertised, path), owners[owner][name], `${tool.name} ${path.join(".")}`);
      stated += 1;
    }
  }
  assert.ok(stated >= 11, `${stated} limits are stated by name`);
});

test("every count a tool schema names is advertised as the length of the list its owner holds, and no listed schema keeps a name in place of a number", async (t) => {
  const tools = await listed(t, await corpusRuntime(t, fakeService()));
  const counted = [];
  for (const tool of configured) {
    const advertised = tools.find((candidate) => candidate.name === tool.name).inputSchema;
    assert.ok(!JSON.stringify(advertised).includes(reference.count_reference), tool.name);
    for (const { path, address } of references(tool.input_schema, reference.count_reference)) {
      const [owner, name] = address.split(reference.owner_separator);
      assert.ok(Array.isArray(lists[owner]?.[name]), `${tool.name} ${address}`);
      assert.equal(at(advertised, path), lists[owner][name].length, `${tool.name} ${path.join(".")}`);
      counted.push(`${tool.name}.${path.join(".")}`);
    }
  }
  assert.deepEqual(counted, ["operation_search.properties.dimensions.minItems", "operation_search.properties.dimensions.maxItems"]);
  const dimensions = tools.find((tool) => tool.name === "operation_search").inputSchema.properties.dimensions;
  assert.deepEqual([dimensions.minItems, dimensions.maxItems, dimensions.prefixItems.length, dimensions.items], [7, 7, 7, false]);
});

test("every position list a tool schema names is advertised as one item per name of the list its owner holds, numbered and described from the dimension definitions", async (t) => {
  const tools = await listed(t, await corpusRuntime(t, fakeService()));
  const definitions = (await read("../config/server/dimensions.json")).definitions;
  const positioned = [];
  for (const tool of configured) {
    const advertised = tools.find((candidate) => candidate.name === tool.name).inputSchema;
    assert.ok(!JSON.stringify(advertised).includes(reference.positions_reference), tool.name);
    for (const { path, address } of references(tool.input_schema, reference.positions_reference)) {
      const [owner, name] = address.split(reference.owner_separator);
      const names = lists[owner][name];
      const items = at(advertised, path);
      assert.equal(items.length, names.length, `${tool.name} ${path.join(".")}`);
      names.forEach((dimension, index) => {
        assert.deepEqual(items[index].type, ["string", "null"], dimension);
        assert.ok(items[index].description.startsWith(`${index + 1} ${dimension}: ${definitions[dimension].question} ${definitions[dimension].definition} `), dimension);
      });
      positioned.push(`${tool.name}.${path.join(".")}`);
    }
  }
  assert.deepEqual(positioned, ["operation_search.properties.dimensions.prefixItems"]);
  assert.deepEqual(Object.keys(definitions), catalogConfig.search.dimensions.names);
});

test("every shape a tool schema names is advertised as the value its owner holds, and no listed schema keeps a name in place of a shape", async (t) => {
  const tools = await listed(t, await corpusRuntime(t, fakeService()));
  const shapes = { shapes: await read("../config/server/shapes.json") };
  const shaped = [];
  for (const tool of configured) {
    const advertised = tools.find((candidate) => candidate.name === tool.name).inputSchema;
    assert.ok(!JSON.stringify(advertised).includes(reference.shape_reference), tool.name);
    for (const { path, address } of references(tool.input_schema, reference.shape_reference)) {
      const [owner, name] = address.split(reference.owner_separator);
      assert.ok(shapes[owner]?.[name] !== undefined, `${tool.name} ${address}`);
      assert.deepEqual(at(advertised, path), shapes[owner][name], `${tool.name} ${path.join(".")}`);
      shaped.push(name);
    }
  }
  assert.deepEqual([...new Set(shaped)].sort(), Object.keys(shapes.shapes).sort());
});

test("a limit, count, position list or shape that no configuration owns stops the schema from being stated, with the configured error", () => {
  const limitUnknown = { code: "api_tools_invalid", message: "A configured API tool schema names a limit that no configuration owns." };
  const countUnknown = { code: "api_tools_invalid", message: "A configured API tool schema counts a list that no configuration owns." };
  const stated = (value) => advertisedSchema({ type: "array", maxItems: value });
  assert.deepEqual(stated({ $count: "dimensions.names" }), { type: "array", maxItems: 7 });
  assert.deepEqual(stated({ $limit: "planning.max_expand" }), { type: "array", maxItems: owners.planning.max_expand });
  for (const address of ["dimensions.unknown", "dimensions", "dimensions.names.extra", "unknown.names", "planning.max_expand", 7]) {
    assert.throws(() => stated({ $count: address }), (error) => error.code === countUnknown.code && error.message === countUnknown.message, String(address));
  }
  for (const address of ["planning.unknown", "dimensions.names", "planning", "planning.max_expand.extra", 7]) {
    assert.throws(() => stated({ $limit: address }), (error) => error.code === limitUnknown.code && error.message === limitUnknown.message, String(address));
  }
  const positionsUnknown = { code: "api_tools_invalid", message: "A configured API tool schema lists positions of a list that no configuration owns, or a position no definition describes." };
  for (const address of ["dimensions.unknown", "dimensions", "dimensions.names.extra", "unknown.names", "planning.max_expand", 7]) {
    assert.throws(() => advertisedSchema({ prefixItems: { $positions: address } }), (error) => error.code === positionsUnknown.code && error.message === positionsUnknown.message, String(address));
  }
  const shapeUnknown = { code: "api_tools_invalid", message: "A configured API tool schema names a shape that no configuration owns." };
  for (const address of ["shapes.unknown", "shapes", "shapes.file_answer.extra", "unknown.file_answer", "dimensions.names", 7]) {
    assert.throws(() => advertisedSchema({ pattern: { $shape: address } }), (error) => error.code === shapeUnknown.code && error.message === shapeUnknown.message, String(address));
  }
});

test("the package's search schema is the input schema its declared search tool advertises", async (t) => {
  const declared = apiOperationsServer.search_tool;
  const tools = await listed(t, await corpusRuntime(t, fakeService()));
  const advertised = tools.find((tool) => tool.name === declared.name).inputSchema;
  assert.deepEqual(apiOperationsServer.searchSchema(), advertised);
  assert.equal(advertised.properties[declared.dimensions_argument].prefixItems.length, catalogConfig.search.dimensions.names.length);
});

test("every range a tool advertises is the range its handler enforces: the edges are taken and one step beyond is refused", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const tools = await listed(t, api);
  const schemaOf = (name) => tools.find((tool) => tool.name === name).inputSchema;
  const id = "fabric/106";
  await operationHandlers.operation_form(api, { id });
  const base = { id, input: {} };
  const saved = await operationHandlers.operation_call(api, base, signal);
  const goal = { operations: [id] };
  const requests = {
    operation_search: (extra) => operationHandlers.operation_search(api, { dimensions: ["list", "workspace", "whole", null, "tenant", null, "user"], ...extra }, signal),
    operation_call: (extra) => operationHandlers.operation_call(api, { ...base, ...extra }, signal),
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
  for (const name of ["operation_plan", "operation_run"]) {
    const operations = schemaOf(name).properties.goal.properties.operations;
    assert.equal(operations.minItems, 1);
    assert.equal(operations.maxItems, undefined);
  }
  assert.deepEqual(probed, [
    "operation_search.offset", "operation_search.limit",
    "operation_call.select", "operation_call.max_items", "operation_call.max_bytes",
    "operation_result.select", "operation_result.offset", "operation_result.max_items", "operation_result.max_bytes",
  ]);
});
