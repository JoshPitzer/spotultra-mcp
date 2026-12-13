import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createGateway, GatewayError } from "@spotultra/gateway-core";

import limitsFixture from "./fixtures/limits.json" with { type: "json" };
import definitions from "./fixtures/catalog.json" with { type: "json" };
import { violationsOf } from "../../../test/support/argument-violations.mjs";

const settings = JSON.parse(await readFile(new URL("../config/routing/spooled.json", import.meta.url), "utf8"));
const diagnostics = JSON.parse(await readFile(new URL("../config/routing/tools.json", import.meta.url), "utf8")).argument_diagnostics;
const definition = definitions.find((entry) => entry.context.length === 0);

const ceiling = 1024;
const acceptedContent = [{ type: "text", text: JSON.stringify({ accepted: true }) }];
let counter = 0;

function fixture(properties, contents, required = []) {
  const tool = { name: "write_text", description: "Writes a text.", inputSchema: { type: "object", required, properties } };
  const calls = [];
  const upstream = {
    async listTools() { return [structuredClone(tool)]; },
    async callTool(target, name, input) { calls.push(input); return { content: structuredClone(acceptedContent) }; },
    async close() {},
  };
  const digest = (text) => createHash("sha256").update(text, "utf8").digest("hex");
  const spooled = {
    facts: (value) => contents.has(value) ? { characters: [...contents.get(value)].length, bytes: Buffer.byteLength(contents.get(value)), sha256: digest(contents.get(value)) } : undefined,
    read: (value) => contents.has(value) && Buffer.byteLength(contents.get(value)) <= ceiling ? contents.get(value) : undefined,
    digest,
  };
  const gateway = createGateway({ definitions: [definition], limits: limitsFixture, upstream, spooled });
  const call = async (args) => {
    return gateway.execute({ server_id: definition.id, tool: tool.name, arguments: args });
  };
  return { call, calls };
}

function spooledAs(contents, text) {
  counter += 1;
  const path = `/data/spool/1/${counter}`;
  contents.set(path, text);
  return path;
}

async function verdict(promise) {
  try { await promise; return "accepted"; }
  catch (error) { assert.ok(error instanceof GatewayError); return error.code; }
}

async function refused(promise) {
  try { await promise; } catch (error) { assert.ok(error instanceof GatewayError); return error; }
  assert.fail("expected a refusal");
}

function placed(schema, value) {
  return schema.type === "array" ? [value] : schema.type === "object" ? { inner: value } : value;
}

test("a spooled text is held to maxLength and minLength by the length counted while it was spooled, and a length checked inside not is decided", async () => {
  const text = { type: "string", minLength: 700, maxLength: 900 };
  const contents = new Map();
  assert.deepEqual((await fixture({ text }, contents).call({ text: spooledAs(contents, "a".repeat(800)) })).content, acceptedContent);
  const over = await refused(fixture({ text }, contents).call({ text: spooledAs(contents, "a".repeat(901)) }));
  assert.equal(over.code, "arguments_invalid");
  assert.deepEqual(violationsOf(over.details).map((entry) => [entry.path, entry.rule, entry.constraint, entry.accepts.maxLength]), [["/text", "maxLength", undefined, 900]]);
  assert.deepEqual(violationsOf((await refused(fixture({ text }, contents).call({ text: spooledAs(contents, "a".repeat(699)) }))).details).map((entry) => entry.rule), ["minLength"]);
  assert.deepEqual((await fixture({ text: { not: { maxLength: 5 } } }, contents).call({ text: spooledAs(contents, "a".repeat(700)) })).content, acceptedContent);
  assert.equal((await refused(fixture({ text: { not: { minLength: 5 } } }, contents).call({ text: spooledAs(contents, "a".repeat(700)) }))).code, "arguments_invalid");
});

const contentChecks = [
  [{ type: "string", pattern: "^x" }, ["x".repeat(900), "y".repeat(900)]],
  [{ type: "string", pattern: "^(\\d+:)?\\d{1,2}:\\d{1,2}:\\d{1,2}$" }, [`${"0".repeat(890)}7:01:00:00`, `${"0".repeat(890)}7:01:00:0!`]],
  [{ type: "string", format: "uri-reference" }, [`./${"a".repeat(900)}`, `%zz${"a".repeat(900)}`]],
  [{ type: "string", format: "uri" }, [`https://example.test/${"a".repeat(900)}`, `no scheme ${"a".repeat(900)}`]],
  [{ not: { pattern: "^x" } }, ["x".repeat(900), "y".repeat(900)]],
  [{ not: { format: "date" } }, ["2020-01-01", `2020-01-01${"a".repeat(900)}`]],
  [{ oneOf: [{ pattern: "^x" }, { type: "string" }] }, ["x".repeat(900), "y".repeat(900)]],
  [{ if: { pattern: "^x" }, then: { maxLength: 5 } }, ["x".repeat(900), "y".repeat(900)]],
  [{ anyOf: [{ pattern: "^x" }, { maxLength: 5 }] }, ["x".repeat(900), "y".repeat(900)]],
  [{ type: "array", items: { pattern: "^x" } }, ["x".repeat(900), "y".repeat(900)]],
  [{ type: "object", additionalProperties: { pattern: "^x" } }, ["x".repeat(900), "y".repeat(900)]],
  [{ type: "array", contains: { pattern: "^x" } }, ["x".repeat(900), "y".repeat(900)]],
  [{ type: "string", format: "date", formatMaximum: "2030-01-01" }, ["2020-01-01", "2040-01-01"]],
  [{ enum: ["a", "é".repeat(400)] }, ["é".repeat(400), "e".repeat(400)]],
  [{ not: { enum: ["é".repeat(400)] } }, ["e".repeat(400), "é".repeat(400)]],
  [{ const: "😀".repeat(200) }, ["😀".repeat(200), "😁".repeat(200)]],
];

test("a pattern, format or comparison gives a spooled text the verdict it gives the same text held in memory, wherever the schema places it", async () => {
  for (const [schema, values] of contentChecks) {
    const verdicts = new Set();
    for (const text of values) {
      const contents = new Map();
      const kept = fixture({ text: schema }, contents);
      const inMemory = await verdict(kept.call({ text: placed(schema, text) }));
      const spool = fixture({ text: schema }, contents);
      const onDisk = await verdict(spool.call({ text: placed(schema, spooledAs(contents, text)) }));
      assert.equal(onDisk, inMemory, `${JSON.stringify(schema)} ${text.slice(0, 12)}`);
      assert.equal(spool.calls.length, kept.calls.length);
      assert.equal(spool.calls.length, inMemory === "accepted" ? 1 : 0);
      verdicts.add(inMemory);
    }
    assert.deepEqual([...verdicts].sort(), ["accepted", "arguments_invalid"], JSON.stringify(schema));
  }
});

test("uniqueItems compares spooled texts by their content, beside texts held in memory and inside items", async () => {
  const contents = new Map();
  const unique = { type: "array", uniqueItems: true };
  const first = spooledAs(contents, "a".repeat(900));
  const same = spooledAs(contents, "a".repeat(900));
  const other = spooledAs(contents, "b".repeat(900));
  assert.equal(await verdict(fixture({ text: unique }, contents).call({ text: [first, other] })), "accepted");
  assert.equal(await verdict(fixture({ text: unique }, contents).call({ text: [first, same] })), "arguments_invalid");
  assert.equal(await verdict(fixture({ text: unique }, contents).call({ text: [first, "a".repeat(900)] })), "arguments_invalid");
  assert.equal(await verdict(fixture({ text: unique }, contents).call({ text: [{ part: first }, { part: same }] })), "arguments_invalid");
  assert.equal(await verdict(fixture({ text: unique }, contents).call({ text: [{ part: first }, { part: other }] })), "accepted");
});

test("a content check on a spooled text larger than the ceiling is unavailable, refused with its own code wherever the schema places it, and a text proven too long is refused as invalid", async () => {
  const over = "x".repeat(ceiling + 1);
  for (const [schema] of contentChecks.filter(([schema]) => JSON.stringify(schema).includes("pattern") || JSON.stringify(schema).includes("format"))) {
    const contents = new Map();
    const { call, calls } = fixture({ text: schema }, contents);
    const error = await refused(call({ text: placed(schema, spooledAs(contents, over)) }));
    assert.equal(error.code, settings.codes.unavailable, JSON.stringify(schema));
    assert.equal(error.message, settings.messages.unavailable + diagnostics.sentence_separator + diagnostics.references_note, JSON.stringify(schema));
    assert.ok(violationsOf(error.details).length > 0, JSON.stringify(schema));
    for (const entry of violationsOf(error.details)) assert.match(entry.rule, /^(pattern|format)$/u, JSON.stringify(schema));
    assert.equal(calls.length, 0);
  }
  const contents = new Map();
  const bounded = await refused(fixture({ text: { type: "string", maxLength: 10, pattern: "^x" } }, contents).call({ text: spooledAs(contents, over) }));
  assert.equal(bounded.code, "arguments_invalid");
  assert.deepEqual(violationsOf(bounded.details).map((entry) => [entry.path, entry.rule]), [["/text", "maxLength"]]);
  assert.equal(await verdict(fixture({ text: { anyOf: [{ type: "string" }, { pattern: "^x" }] } }, contents).call({ text: spooledAs(contents, over) })), "accepted", "a branch that passes before the check is consulted decides the call");
  assert.equal(await verdict(fixture({ text: { anyOf: [{ pattern: "^x" }, { type: "string" }] } }, contents).call({ text: spooledAs(contents, over) })), settings.codes.unavailable, "a check consulted past the ceiling fails closed, even where a later branch would pass");
  assert.equal(await verdict(fixture({ text: { enum: ["a"] } }, contents).call({ text: spooledAs(contents, over) })), "arguments_invalid");
  assert.equal(await verdict(fixture({ text: { not: { const: "a" } } }, contents).call({ text: spooledAs(contents, over) })), "accepted");
});

test("texts that were not spooled are checked as before when a spooled text is beside them, and alone", async () => {
  const contents = new Map();
  const properties = { text: { type: "string" }, named: { type: "string", pattern: "^[a-z]+$" }, link: { type: "string", format: "uri-reference" }, kind: { enum: ["one", "two"] } };
  const { call, calls } = fixture(properties, contents);
  const spooledPath = spooledAs(contents, "a".repeat(900));
  assert.deepEqual((await call({ text: spooledPath, named: "lower", link: "./relative", kind: "two" })).content, acceptedContent);
  const plain = await refused(call({ text: spooledPath, named: "Not-Lower" }));
  assert.equal(plain.code, "arguments_invalid");
  assert.equal((await refused(call({ text: spooledPath, kind: "three" }))).code, "arguments_invalid");
  assert.equal((await refused(call({ text: "plain", named: "Not-Lower" }))).code, "arguments_invalid");
  assert.equal(calls.length, 1);
});

test("a refusal of a spooled value names what the schema declares and never a member name the caller chose", async () => {
  const contents = new Map();
  const chosen = "caller-chosen-name";
  const schema = { type: "object", additionalProperties: { type: "string", pattern: "^x" } };
  const invalid = await refused(fixture({ text: schema }, contents).call({ text: { [chosen]: spooledAs(contents, "y".repeat(900)) } }));
  assert.equal(invalid.code, "arguments_invalid");
  assert.deepEqual(violationsOf(invalid.details).map((entry) => [entry.path, entry.rule]), [["/text/*", "pattern"]]);
  assert.equal(JSON.stringify(invalid.details).includes(chosen), false);
  const unchecked = await refused(fixture({ text: schema }, contents).call({ text: { [chosen]: spooledAs(contents, "x".repeat(ceiling + 1)) } }));
  assert.equal(unchecked.code, settings.codes.unavailable);
  assert.deepEqual(violationsOf(unchecked.details).map((entry) => [entry.path, entry.rule, entry.constraint, entry.accepts.pattern]), [["/text/*", "pattern", undefined, "^x"]]);
  assert.equal(JSON.stringify(unchecked.details).includes(chosen), false);
  assert.equal(JSON.stringify(unchecked.details).includes("/data/spool"), false, "no spool path is named");
});

test("in-memory and spooled refusals preserve JSON Pointer escapes and empty property names", async () => {
  for (const [name, segment] of [["", ""], ["~/", "~0~1"], ["~1/", "~01~1"]]) {
    const contents = new Map();
    const schema = { type: "array", items: { type: "object", properties: { "": { type: "string", pattern: "^x" } }, required: [""] } };
    const { call, calls } = fixture({ [name]: schema }, contents);
    const args = (value) => ({ [name]: [{ "": value }] });
    const expectedPath = `/${segment}/0/`;
    for (const [value, code] of [
      ["y".repeat(900), "arguments_invalid"],
      [spooledAs(contents, "y".repeat(900)), "arguments_invalid"],
      [spooledAs(contents, "y".repeat(ceiling + 1)), settings.codes.unavailable],
    ]) {
      const error = await refused(call(args(value)));
      assert.equal(error.code, code);
      assert.deepEqual(violationsOf(error.details).map((entry) => [entry.path, entry.rule, entry.constraint, entry.accepts.pattern]), [[expectedPath, "pattern", undefined, "^x"]]);
    }
    const missing = await refused(call({ [name]: [{}] }));
    assert.deepEqual(violationsOf(missing.details).map((entry) => [entry.path, entry.rule]), [[expectedPath, "required"]]);
    assert.equal(calls.length, 0);
  }
});

test("uniqueItems, enum and const on a call that holds a spooled value cost time linear in the input", async () => {
  const contents = new Map();
  const properties = { list: { type: "array", uniqueItems: true, items: { type: "string" } }, records: { type: "array", uniqueItems: true }, kind: { enum: ["one", "two"] }, text: { type: "string" } };
  const { call } = fixture(properties, contents);
  const timed = async (count) => {
    const list = Array.from({ length: count }, (_, index) => `item-${index}`);
    const records = Array.from({ length: count }, (_, index) => ({ id: index, name: `record-${index}` }));
    const started = performance.now();
    assert.deepEqual((await call({ list, records, kind: "two", text: spooledAs(contents, "a".repeat(900)) })).content, acceptedContent);
    return performance.now() - started;
  };
  await timed(1000);
  const small = await timed(4000);
  const large = await timed(64000);
  assert.ok(large < 2000, `64,000 items took ${Math.round(large)} ms`);
  assert.ok(large < 40 * Math.max(small, 1), `16 times the items took ${Math.round(large / Math.max(small, 1))} times as long`);
  const repeated = await refused(call({ list: ["a", "b", "a"], text: spooledAs(contents, "a".repeat(900)) }));
  assert.deepEqual(violationsOf(repeated.details).map((entry) => entry.rule), ["uniqueItems"]);
});

test("without a spooled value in the call, uniqueItems over untyped strings and over objects is decided in time linear in the input, and a duplicate is named as Ajv names it", async () => {
  const properties = { list: { type: "array", uniqueItems: true }, records: { type: "array", uniqueItems: true }, typed: { type: "array", uniqueItems: true, items: { type: "string" } } };
  const { call } = fixture(properties, new Map());
  const list = Array.from({ length: 128000 }, (_, index) => `s${index}`);
  const records = Array.from({ length: 64000 }, (_, index) => ({ id: index, tags: [index % 7], name: `r${index}` }));
  const started = performance.now();
  assert.deepEqual((await call({ list, records })).content, acceptedContent);
  const repeated = await refused(call({ list: [...list, list[0]], records: [...records, { name: records[1].name, tags: records[1].tags, id: records[1].id }] }));
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 20000, `128,000 strings and 64,000 objects took ${Math.round(elapsed)} ms; compared in pairs they take minutes`);
  assert.deepEqual(violationsOf(repeated.details).map((entry) => [entry.path, entry.rule]), [["/list", "uniqueItems"], ["/records", "uniqueItems"]]);
  const typed = await refused(call({ typed: ["a", "b", "a"] }));
  assert.deepEqual(violationsOf(typed.details).map((entry) => [entry.rule, entry.message, entry.params]), [["uniqueItems", undefined, { i: 0, j: 2 }]]);
});

test("every keyword the gateway's validators know is classified, and each one that reads a text's content gives a spooled text the verdict of the same text in memory, or check unavailable past the ceiling", async () => {
  const { Ajv } = await import("ajv");
  const { Ajv2019 } = await import("ajv/dist/2019.js");
  const { Ajv2020 } = await import("ajv/dist/2020.js");
  const { default: addFormats } = await import("ajv-formats");
  const classes = JSON.parse(await readFile(new URL("./fixtures/keywords.json", import.meta.url), "utf8"));
  const known = new Set();
  const formats = new Set();
  for (const Validator of [Ajv, Ajv2019, Ajv2020]) {
    const validator = new Validator({ strict: false });
    addFormats(validator);
    for (const keyword of Object.keys(validator.RULES.keywords)) known.add(keyword);
    for (const name of Object.keys(validator.formats)) formats.add(name);
  }
  assert.deepEqual([...known].sort(), Object.values(classes).flat().sort());
  const outcome = async (call, args) => {
    try { await call(args); return ["accepted"]; } catch (error) { return [error.code, ...violationsOf(error.details ?? {}).map((entry) => entry.rule).sort()]; }
  };
  const samples = (size) => ["2026-11-27", "08:00:00Z", "2026-11-27T08:00:00Z", "P1D", "https://example.com/a", "user@example.com", "example.com", "127.0.0.1", "::1", "00000000-0000-4000-8000-000000000001", "/a/b", "0/a", "^a+$", "AAAA", "12", "1.5", `https://example.com/${"a".repeat(size)}`, "a".repeat(size), `${"0".repeat(size)}1`].filter((text) => Buffer.byteLength(text) >= 2);
  const schemas = [
    ...[...formats].map((name) => ({ type: "string", format: name })),
    { type: "string", format: "date", formatMaximum: "2026-12-31", formatExclusiveMinimum: "2026-01-01" },
    { type: "string", format: "date-time", formatMinimum: "2026-01-01T00:00:00Z", formatExclusiveMaximum: "2027-01-01T00:00:00Z" },
    { type: "string", pattern: "^[a-z]+$" },
    { type: "string", maxLength: 600, minLength: 3 },
    { type: "string", contentEncoding: "base64", contentMediaType: "application/json" },
  ];
  let compared = 0;
  for (const size of [400, 2000]) {
    for (const schema of schemas) {
      const contents = new Map();
      const { call } = fixture({ text: schema }, contents);
      for (const text of samples(size)) {
        const inMemory = await outcome(call, { text });
        const spooled = await outcome(call, { text: spooledAs(contents, text) });
        const label = `${JSON.stringify(schema)} on ${Buffer.byteLength(text)} bytes`;
        if (Buffer.byteLength(text) <= ceiling) assert.deepEqual(spooled, inMemory, label);
        else if (spooled[0] !== inMemory[0]) assert.equal(spooled[0], settings.codes.unavailable, label);
        compared += 1;
      }
    }
    const contents = new Map();
    const long = "e".repeat(size);
    const { call } = fixture({ kind: { enum: ["one", long] }, fixed: { const: { name: long } }, list: { type: "array", uniqueItems: true } }, contents);
    for (const args of [{ kind: long }, { kind: `${long}x` }, { fixed: { name: long } }, { fixed: { name: `${long}x` } }, { list: [long, `${long}x`] }, { list: [long, long] }, { list: [{ a: long }, { a: long }] }]) {
      const spooledArgs = JSON.parse(JSON.stringify(args), (key, value) => typeof value === "string" && value.length >= size ? spooledAs(contents, value) : value);
      assert.deepEqual(await outcome(call, spooledArgs), await outcome(call, args), JSON.stringify(args).slice(0, 60));
      compared += 1;
    }
  }
  assert.ok(compared > 500, `${compared} comparisons`);
});

test("ordinary enum values retain object equality and the same diagnostic as a spooled comparison", async () => {
  const values = [{ name: "north", active: true }, { name: "south", active: false }];
  const properties = { region: { enum: values }, note: { type: "string" } };
  const contents = new Map();
  const { call } = fixture(properties, contents);
  const accepted = await call({ region: { active: true, name: "north" }, note: "ok" });
  assert.deepEqual(accepted.content, acceptedContent);
  const ordinary = await refused(call({ region: {}, note: "ok" }));
  const streamed = await refused(call({ region: {}, note: spooledAs(contents, "ok") }));
  assert.deepEqual(ordinary.details, streamed.details);
  assert.equal(violationsOf(ordinary.details)[0].rule, "enum");
});
