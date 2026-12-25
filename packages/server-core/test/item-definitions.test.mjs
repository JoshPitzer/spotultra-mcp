import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sourcesConfig } from "../dist/src/sources/config.js";
import { readItemDefinition } from "../dist/src/sources/definitions.js";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url)));
const folder = "items/definition/7";
const main = `${folder}/definition.json`;
const own = `${folder}/parts/definition.json`;
const nested = `${folder}/parts/pages/{page}/list.yml`;

const definition = (extra = {}) => ({
  document: "item-definition", id: 7, note: "n", on_create: "c", on_update: "u",
  parts: [{ path: "definition.json", required_on: "create", described: true, note: "n", on_create: "c", on_update: "u" }, { path: "pages/{page}/list.yml", described: true }, { path: "free/{name}" }],
  placeholders: [{ name: "page", pattern: "^a$", refused_extensions: [".b"], note: "n" }], ...extra,
});
const described = (extra = {}) => ({ document: "item-definition-part", id: 7, members: [{ name: "a", type: "array", items: "object", members: [{ name: "b", type: "string", required_on: "update", values: ["x"], on_create: "c", on_update: "u" }] }], ...extra });

const files = (changes = {}) => ({ [main]: definition(), [own]: described(), [nested]: described({ type: "array", note: "n", on_create: "c", on_update: "u", members: [] }), ...changes });

function read(changes) {
  const held = files(changes);
  return readItemDefinition(async (path, maxBytes) => {
    const content = held[path];
    if (content === undefined) throw Object.assign(new Error("no file"), { code: "ENOENT" });
    const text = typeof content === "string" ? content : JSON.stringify(content);
    if (text.length > maxBytes) throw new Error("too large");
    return text;
  }, 7);
}

test("a definition is read with its described files at any depth, whatever their type", async () => {
  const { parts, rules, contents } = await read();
  assert.deepEqual(parts.map((part) => part.path), ["definition.json", "pages/{page}/list.yml", "free/{name}"]);
  assert.ok(parts.every((part) => !("described" in part)));
  assert.deepEqual(rules, { note: "n", on_create: "c", on_update: "u", placeholders: definition().placeholders });
  assert.deepEqual(Object.keys(contents), ["definition.json", "pages/{page}/list.yml"]);
  assert.deepEqual(contents["pages/{page}/list.yml"], { type: "array", note: "n", on_create: "c", on_update: "u", members: [] });
});

const broken = [
  ["a missing definition", main, undefined, /missing/u],
  ["a missing described file", nested, undefined, /missing/u],
  ["a file over the size limit", own, `"${"x".repeat(sourcesConfig.definitions.max_bytes)}"`, /larger/u],
  ["a definition that is not JSON", main, "{", /not valid JSON/u],
  ["a described file that is not JSON", nested, "groups:", /not valid JSON/u],
  ["a definition that is a list", main, [], /expected item_definition at \$/u],
  ["a described file that is null", own, "null", /expected item_described_part at \$/u],
  ["an unknown key", main, definition({ file_name: { pattern: "a" } }), /unknown key file_name at \$/u],
  ["no parts", main, { document: "item-definition", id: 7 }, /missing key parts at \$/u],
  ["an unknown root type", own, described({ type: "object" }), /root_type at \$\.type/u],
  ["a part required on an unknown case", main, definition({ parts: [{ path: "a", required_on: "delete" }] }), /case at \$\.parts\[0\]\.required_on/u],
  ["a member required on an unknown case", own, described({ members: [{ name: "a", type: "string", required_on: true }] }), /case at \$\.members\[0\]\.required_on/u],
  ["an unknown key of a nested member", own, described({ members: [{ name: "a", type: "object", members: [{ name: "b", type: "string", kind: "x" }] }] }), /unknown key kind at \$\.members\[0\]\.members\[0\]/u],
  ["another item's file", own, described({ id: 8 }), /different document or item/u],
  ["another document", main, definition({ document: "item-index" }), /different document or item/u],
];

for (const [title, file, content, reason] of broken) test(`${title} makes the definition unavailable and is named`, async () => {
  const result = await read({ [file]: content });
  assert.deepEqual(Object.keys(result), ["problem"]);
  assert.ok(result.problem.includes(file), result.problem);
  assert.match(result.problem, reason);
});

test("every described file that cannot be used is named", async () => {
  const { problem } = await read({ [own]: "{", [nested]: undefined });
  assert.ok(problem.includes(own) && problem.includes(nested), problem);
});

for (const path of ["/a", "a//b", "a/", "", "./a", "a/../../b", "..", "{}/a", "{a"]) test(`the part path ${JSON.stringify(path)} is refused`, async () => {
  assert.match((await read({ [main]: definition({ parts: [{ path }], placeholders: [] }) })).problem, /part_path at \$\.parts\[0\]\.path/u);
});

test("the shapes are the ones the corpus checks", () => {
  const { items, shape_types: corpusTypes } = JSON.parse(readFileSync(join(corpusRoot, "tools/check-corpus/config.json"), "utf8"));
  const { shape } = sourcesConfig;
  const prefix = shape.type_names.object + shape.type_separator;
  const compared = new Set();
  const wrappers = [corpusTypes.list, corpusTypes.distinct].map((wrapper) => wrapper + corpusTypes.separator);
  const compareType = (expected, actual, at) => {
    const wrapper = wrappers.find((candidate) => expected.startsWith(candidate));
    if (wrapper !== undefined) {
      assert.ok(actual.startsWith(wrapper), at);
      compareType(expected.slice(wrapper.length), actual.slice(wrapper.length), at);
    } else if (Object.hasOwn(items.shapes, expected)) {
      assert.ok(actual.startsWith(prefix), at);
      compareShape(expected, actual.slice(prefix.length));
    } else {
      assert.equal(actual, expected, at);
      const pattern = corpusTypes.pattern + corpusTypes.separator;
      if (expected.startsWith(pattern)) assert.equal(shape.patterns[actual.slice(pattern.length)].source, items.patterns[expected.slice(pattern.length)], at);
    }
  };
  const compareShape = (expected, actual) => {
    if (compared.has(expected)) return;
    compared.add(expected);
    for (const presence of ["required", "optional"]) {
      const wanted = items.shapes[expected][presence] ?? {};
      const held = shape.shapes[actual][presence] ?? {};
      assert.deepEqual(Object.keys(held).sort(), Object.keys(wanted).sort(), `${expected} ${presence}`);
      for (const [key, type] of Object.entries(wanted)) compareType(type, held[key], `${expected}.${key}`);
    }
  };
  compareShape(items.roles.definition, shape.root_shapes.definition);
  compareShape(items.roles.content, shape.root_shapes.described_part);
  assert.equal(shape.documents.definition, items.headers.definition.document);
  assert.equal(shape.documents.described_part, items.headers.content.document);
});
