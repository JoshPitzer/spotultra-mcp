import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createGateway } from "@spotultra/gateway-core";
import { createApiOperationsServer } from "@spotultra/server-api-operations";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createGatewayServer } from "../dist/server/create-server.js";

const cli = new URL("../dist/cli.mjs", import.meta.url);
const toolName = "operation_send";
const token = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMtc2VjcmV0In0.c2lnbmF0dXJlLXN5bnRoZXRpYw";
const digest = "d1a6e5f0c3b2a1908f7e6d5c4b3a29180f1e2d3c4b5a69788796a5b4c3d2e1f0";
const operationHash = "0f1e2d3c4b5a69788796a5b4c3d2e1f0d1a6e5f0c3b2a1908f7e6d5c4b3a2918";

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
  const server = createGatewayServer(config, gateway);
  const client = new Client({ name: "arguments-invalid-public", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const tool = (await client.listTools()).tools.find((entry) => entry.name === config.settings.tool.name);
  const identity = { server_id: metadata.id, tool: name };
  const invoke = async (args) => client.callTool({ name: tool.name, arguments: args }, { toolDefinition: tool });
  const described = JSON.parse((await invoke({ mode: "describe", ...identity })).content[0].text);
  const send = async (args) => {
    const result = await invoke({ mode: "call", ...identity, schema_sha256: described.schema_sha256, arguments: args });
    return { result, serialized: JSON.stringify(result), body: JSON.parse(result.content[0].text) };
  };
  return { send, calls };
}

function rejected(reply, name = toolName) {
  assert.equal(reply.result.isError, true);
  assert.equal(reply.body.error.code, "arguments_invalid");
  assert.equal(reply.body.error.details.tool, name);
  return reply.body.error.details.violations;
}

function free(reply, ...values) {
  for (const value of values) assert.equal(reply.serialized.includes(value), false, value);
}

test("wait_for_completion alone selects no send form and the reply names each accepted form without dispatching", async (t) => {
  const { send, calls } = await publicGateway(t);
  const reply = await send({ wait_for_completion: false });
  const [violation, ...rest] = rejected(reply);
  assert.deepEqual(rest, []);
  assert.equal(violation.rule, "oneOf");
  assert.equal(violation.path, "");
  assert.deepEqual(violation.params, { passingSchemas: null });
  assert.deepEqual(violation.supplied, ["wait_for_completion"]);
  assert.match(violation.note, /none of the accepted forms/u);
  const forms = violation.alternatives.map((form) => form.violations.map((entry) => [entry.rule, entry.path]));
  assert.deepEqual(forms, [[["required", "/digest"]], [["required", "/resume_token"]], [["required", "/id"], ["required", "/operation_sha256"]]]);
  const [composed, resumed, byId] = violation.alternatives;
  assert.match(composed.schema.description, /digest a successful operation_compose returned/u);
  assert.match(composed.violations[0].accepts.description, /successful operation_compose/u);
  assert.equal(composed.violations[0].accepts.pattern, "^[a-f0-9]{64}$");
  assert.match(resumed.schema.description, /resume_token/u);
  assert.deepEqual(byId.schema.required, ["id", "operation_sha256"]);
  assert.ok(byId.schema.not.anyOf.some((entry) => entry.required.includes("digest")));
  assert.equal(calls.length, 0);
});

test("a wrong type in an identifiable form names the member and its expected type without echoing the token", async (t) => {
  const { send, calls } = await publicGateway(t);
  const reply = await send({ resume_token: token, wait_for_completion: "no" });
  const violations = rejected(reply);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].path, "/wait_for_completion");
  assert.equal(violations[0].rule, "type");
  assert.equal(violations[0].constraint, "boolean");
  assert.equal(violations[0].accepts.type, "boolean");
  free(reply, token, "\"no\"");
  assert.equal(calls.length, 0);
});

test("a digest that breaks its pattern and a mix of two forms report constraints without echoing digests", async (t) => {
  const { send, calls } = await publicGateway(t);
  const malformed = await send({ digest: digest.toUpperCase() });
  const [pattern] = rejected(malformed);
  assert.deepEqual([pattern.path, pattern.rule, pattern.constraint], ["/digest", "pattern", "^[a-f0-9]{64}$"]);
  free(malformed, digest.toUpperCase());
  const mixed = await send({ digest, id: "fabric/573", operation_sha256: operationHash });
  const [choice] = rejected(mixed);
  assert.equal(choice.rule, "oneOf");
  assert.deepEqual(choice.supplied, ["digest", "id", "operation_sha256"]);
  assert.deepEqual(choice.alternatives.map((form) => form.violations.map((entry) => entry.rule)), [["not"], ["not", "required"], ["not"]]);
  free(mixed, digest, operationHash, "fabric/573");
  assert.equal(calls.length, 0);
});

test("a valid send still dispatches exactly once", async (t) => {
  const { send, calls } = await publicGateway(t);
  const reply = await send({ digest, wait_for_completion: false });
  assert.equal(reply.result.isError, false);
  assert.equal(reply.body.kind, "tool_result");
  assert.deepEqual(calls, [{ name: toolName, input: { digest, wait_for_completion: false } }]);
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
  const [extra] = rejected(undeclared, mapTool.name);
  assert.deepEqual([extra.path, extra.rule, extra.params], ["", "additionalProperties", {}]);
  assert.match(extra.note, /not repeated/u);
  assert.deepEqual(extra.members, ["input", "labels", "names", "item"]);
  const keyed = await send({ input: { [secretName]: "x" } });
  const [mapped] = rejected(keyed, mapTool.name);
  assert.deepEqual([mapped.path, mapped.rule, mapped.accepts], ["/input/*", "type", { type: "integer" }]);
  assert.match(mapped.path_note, /never repeated/u);
  const patterned = await send({ labels: { [`x-${secretName}`]: 5, [secretName]: "y" } });
  assert.deepEqual(rejected(patterned, mapTool.name).map((entry) => [entry.path, entry.rule, entry.accepts]), [["/labels", "additionalProperties", mapTool.inputSchema.properties.labels], ["/labels/*", "type", { type: "string" }]]);
  const named = await send({ names: { [secretName]: 1 } });
  const rules = rejected(named, mapTool.name);
  assert.ok(rules.every((entry) => entry.path === "/names" && !Object.hasOwn(entry.params, "propertyName")));
  assert.ok(rules.some((entry) => entry.rule === "propertyNames"));
  const referenced = await send({ item: { size: "big" } });
  const [sized] = rejected(referenced, mapTool.name);
  assert.deepEqual([sized.path, sized.rule, sized.accepts], ["/item/size", "type", { type: "integer", description: "Item size." }]);
  for (const reply of [undeclared, keyed, patterned, named, referenced]) free(reply, secretName, "sk_live");
  assert.equal(calls.length, 0);
});

test("a send form with an undeclared member counts it without naming it", async (t) => {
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
