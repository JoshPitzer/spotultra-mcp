import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createGateway, GatewayError } from "@spotultra/gateway-core";

const runtime = JSON.parse(await readFile(new URL("../../spotultra-mcp/config/runtime.json", import.meta.url), "utf8"));
const catalog = JSON.parse(await readFile(new URL("../../spotultra-mcp/data/microsoft-upstreams.json", import.meta.url), "utf8"));
const settings = JSON.parse(await readFile(new URL("../config/routing/spooled.json", import.meta.url), "utf8"));
const definition = catalog.upstreams.find((entry) => entry.context.length === 0);

const spooledPath = "/data/spool/1/a";
const otherPath = "/data/spool/1/b";
const sameLength = "x".repeat(70000);

function fixture(properties, lengths, required = []) {
  const tool = { name: "write_text", description: "Writes a text.", inputSchema: { type: "object", required, properties } };
  const calls = [];
  const upstream = {
    async listTools() { return [structuredClone(tool)]; },
    async callTool(target, name, input) { calls.push(input); return { accepted: true }; },
    async close() {},
  };
  const spooled = { characters: (value) => lengths.get(value) };
  const gateway = createGateway({ definitions: [definition], limits: runtime.gateway_limits, upstream, spooled });
  const call = async (args) => {
    const described = await gateway.execute({ mode: "describe", server_id: definition.id, tool: tool.name });
    return gateway.execute({ mode: "call", server_id: definition.id, tool: tool.name, schema_sha256: described.schema_sha256, arguments: args });
  };
  return { call, calls };
}

async function refused(promise) {
  try { await promise; } catch (error) { assert.ok(error instanceof GatewayError); return error; }
  assert.fail("expected a refusal");
}

const lengths = new Map([[spooledPath, 70000], [otherPath, 70000]]);

test("a spooled text is held to maxLength and minLength by the length counted while it was spooled, and a length checked inside not is decided", async () => {
  const text = { type: "string", minLength: 70000, maxLength: 90000 };
  assert.equal((await fixture({ text }, new Map([[spooledPath, 80000]])).call({ text: spooledPath })).result.accepted, true);
  const over = await refused(fixture({ text }, new Map([[spooledPath, 90001]])).call({ text: spooledPath }));
  assert.equal(over.code, "arguments_invalid");
  assert.equal(over.message, settings.messages.length);
  assert.deepEqual([over.details.keyword, over.details.path], ["maxLength", "/text"]);
  assert.equal((await refused(fixture({ text }, new Map([[spooledPath, 69999]])).call({ text: spooledPath }))).details.keyword, "minLength");
  assert.equal((await fixture({ text: { not: { maxLength: 5 } } }, lengths).call({ text: spooledPath })).result.accepted, true);
  assert.equal((await refused(fixture({ text: { not: { minLength: 5 } } }, lengths).call({ text: spooledPath }))).code, "arguments_invalid");
});

test("a pattern or format that would be checked against a spooled text refuses the call, wherever the schema places it and whether or not the whole schema passes", async () => {
  const cases = [
    [{ type: "string", pattern: "^x" }, "pattern"],
    [{ type: "string", format: "uri-reference" }, "format"],
    [{ not: { pattern: "^x" } }, "pattern"],
    [{ not: { format: "date" } }, "format"],
    [{ oneOf: [{ pattern: "^x" }, { type: "string" }] }, "pattern"],
    [{ if: { pattern: "^x" }, then: { maxLength: 5 } }, "pattern"],
    [{ anyOf: [{ pattern: "^x" }, { type: "string" }] }, "pattern"],
    [{ type: "array", items: { pattern: "^x" } }, "pattern"],
    [{ type: "object", additionalProperties: { pattern: "^x" } }, "pattern"],
    [{ type: "array", contains: { pattern: "^x" } }, "pattern"],
    [{ type: "string", format: "date", formatMaximum: "2030-01-01" }, "format"],
  ];
  for (const [schema, keyword] of cases) {
    const { call, calls } = fixture({ text: schema }, lengths);
    const value = schema.type === "array" ? [spooledPath] : schema.type === "object" ? { inner: spooledPath } : spooledPath;
    const error = await refused(call({ text: value }));
    assert.equal(error.code, "arguments_invalid", JSON.stringify(schema));
    assert.equal(error.message, settings.messages.unchecked, JSON.stringify(schema));
    assert.equal(error.details.keyword, keyword, JSON.stringify(schema));
    assert.equal(calls.length, 0);
  }
});

test("a comparison with a spooled text is decided by length where the lengths differ, and refuses the call where they are equal", async () => {
  const accepted = [
    [{ not: { enum: ["a"] } }, spooledPath],
    [{ not: { const: "a" } }, spooledPath],
    [{ type: "array", uniqueItems: true }, [spooledPath, "short"]],
  ];
  for (const [schema, value] of accepted) assert.equal((await fixture({ text: schema }, lengths).call({ text: value })).result.accepted, true, JSON.stringify(schema));
  assert.equal((await refused(fixture({ text: { enum: ["a", "b"] } }, lengths).call({ text: spooledPath }))).code, "arguments_invalid");
  const refusals = [
    [{ not: { enum: [sameLength] } }, spooledPath, "enum"],
    [{ const: sameLength }, spooledPath, "const"],
    [{ type: "array", uniqueItems: true }, [spooledPath, otherPath], "uniqueItems"],
    [{ type: "array", uniqueItems: true }, [spooledPath, sameLength], "uniqueItems"],
  ];
  for (const [schema, value, keyword] of refusals) {
    const error = await refused(fixture({ text: schema }, lengths).call({ text: value }));
    assert.equal(error.message, settings.messages.unchecked, JSON.stringify(schema));
    assert.equal(error.details.keyword, keyword, JSON.stringify(schema));
  }
  const repeated = await refused(fixture({ text: { type: "array", uniqueItems: true } }, lengths).call({ text: [spooledPath, spooledPath] }));
  assert.notEqual(repeated.message, settings.messages.unchecked);
});

test("texts that were not spooled are checked as before when a spooled text is beside them, and alone", async () => {
  const properties = { text: { type: "string" }, named: { type: "string", pattern: "^[a-z]+$" }, link: { type: "string", format: "uri-reference" }, kind: { enum: ["one", "two"] } };
  const { call, calls } = fixture(properties, lengths);
  assert.equal((await call({ text: spooledPath, named: "lower", link: "./relative", kind: "two" })).result.accepted, true);
  const plain = await refused(call({ text: spooledPath, named: "Not-Lower" }));
  assert.equal(plain.code, "arguments_invalid");
  assert.notEqual(plain.message, settings.messages.unchecked);
  assert.equal((await refused(call({ text: spooledPath, kind: "three" }))).code, "arguments_invalid");
  assert.equal((await refused(call({ text: "plain", named: "Not-Lower" }))).code, "arguments_invalid");
  assert.equal(calls.length, 1);
});
