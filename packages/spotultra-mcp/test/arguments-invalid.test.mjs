import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createGateway } from "@spotultra/gateway-core";
import { apiOperationsServer } from "@spotultra/server-api-operations";
import { createApiOperationsServer } from "../../servers/api-operations/dist/src/server/index.js";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createGatewayServer } from "../dist/server/create-server.js";
import { flatViolations, violationsOf } from "../../../test/support/argument-violations.mjs";

const cli = new URL("../dist/cli.mjs", import.meta.url);
const toolName = "operation_call";
const token = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMtc2VjcmV0In0.c2lnbmF0dXJlLXN5bnRoZXRpYw";

async function advertised(t) {
  const server = createApiOperationsServer({});
  const client = new Client({ name: "arguments-invalid", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return JSON.parse(JSON.stringify((await client.listTools()).tools));
}

async function publicGateway(t, listed, name = toolName) {
  const home = await mkdtemp(join(tmpdir(), "spotultra-arguments-invalid-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = await loadConfiguration(cli.href, { home, profile: join(home, "profile.json"), auth_mode: "own-app" });
  const metadata = config.settings.authored_servers["api-operations"];
  const tools = listed ?? await advertised(t);
  const calls = [];
  const gateway = createGateway({
    definitions: [{ ...metadata, source: "shipped", kind: "spotultra", endpoint: "http://127.0.0.1:1/mcp", resource: null, context: [] }],
    limits: config.settings.gateway_limits,
    upstream: {
      listTools: async () => structuredClone(tools),
      callTool: async (_target, name, input) => { calls.push({ name, input }); return { isError: false, content: [{ type: "text", text: "{}" }] }; },
      async close() {},
    },
  });
  const server = createGatewayServer(config, gateway, { dimensions_schema: apiOperationsServer.searchSchema().properties[apiOperationsServer.search_tool.dimensions_argument], compactSearch: apiOperationsServer.compactSearch, instructions: config.instructions, exposed_tools: [], status: async () => ({}) });
  const client = new Client({ name: "arguments-invalid-public", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const tool = (await client.listTools()).tools.find((entry) => entry.name === config.settings.tool.name);
  const identity = { server_id: metadata.id, tool: name };
  const invoke = async (args) => client.callTool({ name: tool.name, arguments: args }, { toolDefinition: tool });
  const send = async (args) => {
    const result = await invoke({ ...identity, arguments: args });
    return { result, serialized: JSON.stringify(result), body: JSON.parse(result.content[0].text) };
  };
  return { send, calls };
}

function rejected(reply) {
  assert.equal(reply.result.isError, true);
  assert.equal(reply.body.error.code, "arguments_invalid");
  assert.equal(Object.hasOwn(reply.body.error.details, "tool"), false);
  return violationsOf(reply.body.error.details);
}

function free(reply, ...values) {
  for (const value of values) assert.equal(reply.serialized.includes(value), false, value);
}

test("wait_for_completion alone selects no call form and the reply names each accepted form without dispatching", async (t) => {
  const { send, calls } = await publicGateway(t);
  const reply = await send({ wait_for_completion: false });
  const [violation, ...rest] = rejected(reply);
  assert.deepEqual(rest, []);
  assert.equal(violation.rule, "oneOf");
  assert.equal(violation.path, "");
  assert.equal(Object.hasOwn(violation, "params"), false);
  assert.deepEqual(violation.supplied, ["wait_for_completion"]);
  assert.match(violation.note, /none of the accepted forms/u);
  const forms = violation.branches.map((form) => form.violations.map((entry) => [entry.rule, entry.path]));
  assert.deepEqual(forms, [[["required", "/resume_token"]], [["required", "/id"]]]);
  const [resumed, byId] = violation.branches;
  assert.match(resumed.schema.description, /resume_token/u);
  assert.deepEqual(byId.schema.required, ["id"]);
  assert.ok(byId.schema.not.anyOf.some((entry) => entry.required.includes("resume_token")));
  assert.equal(calls.length, 0);
});

test("a wrong type in an identifiable form names the member and its expected type without echoing the token", async (t) => {
  const { send, calls } = await publicGateway(t);
  const reply = await send({ resume_token: token, wait_for_completion: "no" });
  const violations = rejected(reply);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].path, "/wait_for_completion");
  assert.equal(violations[0].rule, "type");
  assert.equal(Object.hasOwn(violations[0], "constraint"), false);
  assert.equal(violations[0].accepts.type, "boolean");
  free(reply, token, "\"no\"");
  assert.equal(calls.length, 0);
});

test("a mix of two forms reports constraints without echoing tokens", async (t) => {
  const { send, calls } = await publicGateway(t);
  const mixed = await send({ resume_token: token, id: "fabric/573" });
  const [choice] = rejected(mixed);
  assert.equal(choice.rule, "oneOf");
  assert.deepEqual(choice.supplied, ["resume_token", "id"]);
  assert.deepEqual(choice.branches.map((form) => form.violations.map((entry) => entry.rule)), [["not"], ["not"]]);
  free(mixed, token, "fabric/573");
  assert.equal(calls.length, 0);
});

test("a valid call still dispatches exactly once", async (t) => {
  const { send, calls } = await publicGateway(t);
  const reply = await send({ resume_token: token, wait_for_completion: false });
  assert.equal(reply.result.isError, false);
  assert.deepEqual(reply.result.content, [{ type: "text", text: "{}" }]);
  assert.deepEqual(calls, [{ name: toolName, input: { resume_token: token, wait_for_completion: false } }]);
});

const secretName = "sk_live_51Hc9QzSyntheticSecretName";
const mapTool = {
  name: "synthetic_maps",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      input: { type: "object", additionalProperties: { type: "integer" } },
      labels: { type: "object", patternProperties: { "^x-": { type: "string" } }, additionalProperties: false },
      names: { type: "object", propertyNames: { maxLength: 4 } },
      item: { $ref: "#/$defs/item" },
    },
    $defs: { item: { type: "object", properties: { size: { type: "integer", description: "Item size." } } } },
  },
};

test("member names the caller chose are never repeated: undeclared members, map keys, pattern and name rules", async (t) => {
  const { send, calls } = await publicGateway(t, [mapTool], mapTool.name);
  const undeclared = await send({ [secretName]: 1 });
  const [extra] = rejected(undeclared);
  assert.deepEqual([extra.path, extra.rule, extra.params, extra.constraint], ["", "additionalProperties", undefined, false]);
  assert.match(extra.note, /not repeated/u);
  assert.deepEqual(extra.members, ["input", "labels", "names", "item"]);
  const keyed = await send({ input: { [secretName]: "x" } });
  const [mapped] = rejected(keyed);
  assert.deepEqual([mapped.path, mapped.rule, mapped.accepts], ["/input/*", "type", { type: "integer" }]);
  assert.match(keyed.body.error.details.path_note, /never repeated/u);
  const patterned = await send({ labels: { [`x-${secretName}`]: 5, [secretName]: "y" } });
  assert.deepEqual(rejected(patterned).map((entry) => [entry.path, entry.rule, entry.accepts]), [["/labels", "additionalProperties", mapTool.inputSchema.properties.labels], ["/labels/*", "type", { type: "string" }]]);
  const named = await send({ names: { [secretName]: 1 } });
  const rules = rejected(named);
  assert.ok(rules.every((entry) => entry.path === "/names" && !Object.hasOwn(entry.params ?? {}, "propertyName")));
  assert.ok(rules.some((entry) => entry.rule === "propertyNames"));
  const referenced = await send({ item: { size: "big" } });
  const [sized] = rejected(referenced);
  assert.deepEqual([sized.path, sized.rule, sized.accepts], ["/item/size", "type", { type: "integer", description: "Item size." }]);
  for (const reply of [undeclared, keyed, patterned, named, referenced]) free(reply, secretName, "sk_live");
  assert.equal(calls.length, 0);
});

test("a call form with an undeclared member counts it without naming it", async (t) => {
  const { send, calls } = await publicGateway(t);
  const reply = await send({ wait_for_completion: false, [secretName]: 1 });
  const violations = rejected(reply);
  const choice = violations.find((entry) => entry.rule === "oneOf");
  assert.deepEqual(choice.supplied, ["wait_for_completion"]);
  assert.equal(choice.supplied_undeclared, 1);
  assert.ok(violations.some((entry) => entry.rule === "additionalProperties" && entry.path === ""));
  free(reply, secretName, "sk_live");
  assert.equal(calls.length, 0);
});

const hidden = "zk_live_51Hc9QzSyntheticHiddenName";
const loose = { "^z": { type: "integer" } };
const formsTool = {
  name: "synthetic_forms",
  inputSchema: {
    type: "object",
    properties: {
      one: { type: "object", patternProperties: loose, oneOf: [{ properties: { a: { type: "string" } }, required: ["a"] }, { properties: { b: { type: "integer" } }, required: ["b"] }] },
      any: { type: "object", patternProperties: loose, anyOf: [{ properties: { c: { type: "string" } } }] },
      all: { type: "object", patternProperties: loose, allOf: [{ properties: { d: { type: "integer" } } }] },
      cond: { type: "object", patternProperties: loose, if: { properties: { mode: { const: "x" } }, required: ["mode"] }, then: { properties: { e: { type: "integer" } } }, else: { properties: { f: { type: "integer" } } } },
      ref: { $ref: "#/$defs/thing" },
      anchor: { $ref: "#it" },
      list: { type: "array", items: { type: "object", patternProperties: loose, allOf: [{ properties: { g: { type: "integer" } } }] } },
      size: { type: "string" },
    },
    $defs: {
      thing: { type: "object", patternProperties: loose, properties: { h: { type: "integer" } } },
      anchored: { $anchor: "it", type: "object", properties: { size: { type: "integer" } } },
    },
  },
};

function flat(reply) {
  rejected(reply);
  return flatViolations(reply.body.error.details);
}

test("names the schema declares inside oneOf, anyOf, allOf, if/then/else, $ref targets and array items are named, and undeclared names beside them are not", async (t) => {
  const { send, calls } = await publicGateway(t, [formsTool], formsTool.name);
  const cases = [
    [{ one: { a: 5, [hidden]: "s" } }, "/one/a", "/one/*", "string"],
    [{ any: { c: 5, [hidden]: "s" } }, "/any/c", "/any/*", "string"],
    [{ all: { d: "x", [hidden]: "s" } }, "/all/d", "/all/*", "integer"],
    [{ cond: { mode: "x", e: "no", [hidden]: "s" } }, "/cond/e", "/cond/*", "integer"],
    [{ cond: { mode: "y", f: "no", [hidden]: "s" } }, "/cond/f", "/cond/*", "integer"],
    [{ ref: { h: "no", [hidden]: "s" } }, "/ref/h", "/ref/*", "integer"],
    [{ list: [{ g: "no", [hidden]: "s" }] }, "/list/0/g", "/list/0/*", "integer"],
  ];
  for (const [args, declared, undeclared, type] of cases) {
    const reply = await send(args);
    const all = flat(reply);
    const named = all.find((entry) => entry.path === declared && entry.rule === "type");
    assert.ok(named, JSON.stringify([declared, all.map((entry) => entry.path)]));
    assert.equal(Object.hasOwn(named, "constraint"), false);
    assert.equal(named.accepts.type, type);
    const masked = all.find((entry) => entry.path === undeclared);
    assert.ok(masked, JSON.stringify([undeclared, all.map((entry) => entry.path)]));
    assert.deepEqual(masked.accepts, { type: "integer" });
    free(reply, hidden, "zk_live");
  }
  assert.equal(calls.length, 0);
});

test("a $ref to an anchor is followed, so its members are named with the anchored schema", async (t) => {
  const { send } = await publicGateway(t, [formsTool], formsTool.name);
  const [entry] = rejected(await send({ anchor: { size: "x" } }));
  assert.deepEqual([entry.path, entry.rule, entry.accepts], ["/anchor/size", "type", { type: "integer" }]);
});

test("identical violations for many undeclared members are merged into one with a count", async (t) => {
  const { send } = await publicGateway(t, [mapTool], mapTool.name);
  const reply = await send(Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`${secretName}${index}`, 1])));
  const violations = rejected(reply);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].occurrences, 30);
  assert.equal(Object.hasOwn(reply.body.error.details, "violations_omitted"), false);
  free(reply, secretName, "sk_live");
});

test("operation_plan names a set's declared member inside its oneOf forms and masks the answer key the caller chose", async (t) => {
  const { send, calls } = await publicGateway(t, undefined, "operation_plan");
  const reply = await send({ goal: { operations: ["fabric/679"] }, answers: { [hidden]: { set: { folder: 5 } } } });
  const all = flat(reply);
  const folder = all.find((entry) => entry.path === "/answers/*/set/folder");
  assert.ok(folder, JSON.stringify(all.map((entry) => [entry.path, entry.rule])));
  assert.equal(folder.rule, "type");
  assert.equal(folder.accepts.type, "string");
  free(reply, hidden, "zk_live");
  assert.equal(calls.length, 0);
});

test("a name the schema declares only through propertyNames is named, and another name beside it is not", async (t) => {
  const plain = { name: "synthetic_named", inputSchema: { type: "object", properties: { names: { type: "object", propertyNames: { enum: ["alpha"] }, additionalProperties: { type: "integer" } } } } };
  const { send } = await publicGateway(t, [plain], plain.name);
  const reply = await send({ names: { alpha: "x" } });
  assert.deepEqual(rejected(reply).map((entry) => [entry.path, entry.rule]), [["/names/alpha", "type"]]);
  const other = await send({ names: { [hidden]: "x" } });
  assert.ok(rejected(other).every((entry) => entry.path.startsWith("/names") && !entry.path.includes("zk_")));
  free(other, hidden, "zk_live");
});
