import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createReplacingWriter } from "../dist/src/index.js";

async function root(t) {
  const folder = await mkdtemp(join(tmpdir(), "replacing-writer-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test("a file is written at its location under the root and replaces what is there, with no temporary file left", async (t) => {
  const writer = createReplacingWriter(await root(t));
  const first = await writer.write(["a", "b", "file.json"], "one");
  assert.equal(first, join(writer.root, "a", "b", "file.json"));
  await writer.write(["a", "b", "file.json"], (async function* () { yield "t"; yield Buffer.from("wo"); })());
  assert.equal(await readFile(first, "utf8"), "two");
  assert.deepEqual(await readdir(join(writer.root, "a", "b")), ["file.json"]);
});

test("a location must be plain names inside the root", async (t) => {
  const writer = createReplacingWriter(await root(t));
  for (const location of [["..", "out.json"], ["a", ".", "b.json"], ["a/b.json"], [""]]) await assert.rejects(writer.write(location, "x"), { code: "answer_location_invalid" });
});

test("clear removes the files directly in a folder and keeps its folders; remove takes the whole folder; make creates one", async (t) => {
  const writer = createReplacingWriter(await root(t));
  await writer.write(["q", "1.json"], "1");
  await writer.write(["q", "inner", "2.json"], "2");
  await writer.clear(["q"]);
  assert.deepEqual(await readdir(join(writer.root, "q")), ["inner"]);
  await writer.clear(["missing"]);
  await writer.remove(["q"]);
  assert.deepEqual(await readdir(writer.root), []);
  const made = await writer.make(["x", "y"]);
  assert.deepEqual(await readdir(made), []);
});
