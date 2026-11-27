import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createGateway, GatewayError } from "@spotultra/gateway-core";

const runtime = JSON.parse(await readFile(new URL("../../spotultra-mcp/config/runtime.json", import.meta.url), "utf8"));
const catalog = JSON.parse(await readFile(new URL("../../spotultra-mcp/data/microsoft-upstreams.json", import.meta.url), "utf8"));
const settings = JSON.parse(await readFile(new URL("../config/routing/spooled.json", import.meta.url), "utf8"));
const definition = catalog.upstreams.find((entry) => entry.context.length === 0);

const tool = {
  name: "write_text",
  description: "Writes a text.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["text"],
    properties: {
      text: { type: "string", minLength: 70000, maxLength: 90000 },
      free: { type: "string" },
      named: { type: "string", pattern: "^[a-z]+$" },
      link: { type: "string", format: "uri-reference" },
      either: { anyOf: [{ type: "string", pattern: "^[a-z]+$" }, { type: "string", maxLength: 100000 }] },
    },
  },
};

function fixture(lengths) {
  const calls = [];
  const upstream = {
    async listTools() { return [structuredClone(tool)]; },
    async callTool(target, name, input) { calls.push(input); return { accepted: true }; },
    async close() {},
  };
  const spooled = { characters: (value) => lengths.get(value) };
  return { gateway: createGateway({ definitions: [definition], limits: runtime.gateway_limits, upstream, spooled }), calls };
}

async function call(gateway, args) {
  const described = await gateway.execute({ mode: "describe", server_id: definition.id, tool: tool.name });
  return gateway.execute({ mode: "call", server_id: definition.id, tool: tool.name, schema_sha256: described.schema_sha256, arguments: args });
}

async function refused(promise) {
  try { await promise; } catch (error) { assert.ok(error instanceof GatewayError); return error; }
  assert.fail("expected a refusal");
}

const spooledPath = "/data/spool/1/a";
const otherPath = "/data/spool/1/b";

test("a spooled text is held to maxLength and minLength by the length counted while it was spooled, as a text given in the call is", async () => {
  const within = fixture(new Map([[spooledPath, 80000]]));
  assert.equal((await call(within.gateway, { text: spooledPath })).result.accepted, true);
  assert.deepEqual(within.calls, [{ text: spooledPath }]);
  const over = fixture(new Map([[spooledPath, 90001]]));
  const long = await refused(call(over.gateway, { text: spooledPath }));
  assert.equal(long.code, "arguments_invalid");
  assert.equal(long.message, settings.messages.length);
  assert.equal(long.details.keyword, "maxLength");
  const under = fixture(new Map([[spooledPath, 69999]]));
  assert.equal((await refused(call(under.gateway, { text: spooledPath }))).details.keyword, "minLength");
  assert.equal(over.calls.length + under.calls.length, 0);
});

test("a spooled text in a field with a pattern or a format is refused with its own message and never passes unchecked", async () => {
  const { gateway, calls } = fixture(new Map([[spooledPath, 80000], [otherPath, 70000]]));
  const patterned = await refused(call(gateway, { text: spooledPath, named: otherPath }));
  assert.equal(patterned.code, "arguments_invalid");
  assert.equal(patterned.message, settings.messages.unchecked);
  assert.equal(patterned.details.keyword, "pattern");
  const formatted = await refused(call(gateway, { text: spooledPath, link: otherPath }));
  assert.equal(formatted.message, settings.messages.unchecked);
  assert.equal(formatted.details.keyword, "format");
  assert.equal(calls.length, 0);
});

test("a spooled text satisfies a schema branch it fits, and texts that were not spooled are checked as before", async () => {
  const { gateway, calls } = fixture(new Map([[spooledPath, 80000], [otherPath, 70000]]));
  assert.equal((await call(gateway, { text: spooledPath, either: otherPath, free: otherPath })).result.accepted, true);
  const plain = await refused(call(gateway, { text: spooledPath, named: "Not-Lower" }));
  assert.equal(plain.code, "arguments_invalid");
  assert.notEqual(plain.message, settings.messages.unchecked);
  assert.equal((await call(gateway, { text: spooledPath, named: "lower", link: "./relative" })).result.accepted, true);
  const short = await refused(call(gateway, { text: "too short" }));
  assert.equal(short.code, "arguments_invalid");
  assert.equal(calls.length, 2);
});
