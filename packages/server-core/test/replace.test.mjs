import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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
  const folder = await root(t);
  const writer = createReplacingWriter(folder);
  const first = await writer.write(["a", "b", "file.json"], "one");
  assert.equal(first, join(folder, "a", "b", "file.json"));
  await writer.write(["a", "b", "file.json"], (async function* () { yield "t"; yield Buffer.from("wo"); })());
  assert.equal(await readFile(first, "utf8"), "two");
  assert.deepEqual(await readdir(join(folder, "a", "b")), ["file.json"]);
});

test("a location must be plain names inside the root", async (t) => {
  const writer = createReplacingWriter(await root(t));
  for (const location of [["..", "out.json"], ["a", ".", "b.json"], ["a/b.json"], [""]]) await assert.rejects(writer.write(location, "x"), { code: "answer_location_invalid" });
});

test("clear removes the files directly in a folder and keeps its folders; remove takes the whole folder; make creates one", async (t) => {
  const folder = await root(t);
  const writer = createReplacingWriter(folder);
  await writer.write(["q", "1.json"], "1");
  await writer.write(["q", "inner", "2.json"], "2");
  await writer.clear(["q"]);
  assert.deepEqual(await readdir(join(folder, "q")), ["inner"]);
  await writer.clear(["missing"]);
  await writer.remove(["q"]);
  assert.deepEqual(await readdir(folder), []);
  const made = await writer.make(["x", "y"]);
  assert.deepEqual(await readdir(made), []);
});

test("append adds to the end of a file and creates it with its folders, read gives a file's text or nothing, and list gives a folder's names in order without temporary files", async (t) => {
  const folder = await root(t);
  const writer = createReplacingWriter(folder);
  const path = await writer.append(["r", "log.jsonl"], "a\n");
  await writer.append(["r", "log.jsonl"], "b\n");
  assert.equal(await readFile(path, "utf8"), "a\nb\n");
  assert.equal(await writer.read(["r", "log.jsonl"]), "a\nb\n");
  assert.equal(await writer.read(["r", "none.json"]), undefined);
  await writer.write(["r", "2.json"], "2");
  await writer.write(["r", "1.json"], "1");
  await writeFile(join(folder, "r", ".x.partial"), "");
  assert.deepEqual(await writer.list(["r"]), ["1.json", "2.json", "log.jsonl"]);
  assert.deepEqual(await writer.list(["missing"]), []);
  await assert.rejects(writer.append(["..", "x"], "x"), { code: "answer_location_invalid" });
  await assert.rejects(writer.read(["a/b"]), { code: "answer_location_invalid" });
});

test("create writes a file only when none is there, and delete removes one that is there or nothing", async (t) => {
  const writer = createReplacingWriter(await root(t));
  assert.equal(await writer.create(["h", "holder.json"], "one"), true);
  assert.equal(await writer.create(["h", "holder.json"], "two"), false);
  assert.equal(await writer.read(["h", "holder.json"]), "one");
  await writer.delete(["h", "holder.json"]);
  await writer.delete(["h", "holder.json"]);
  assert.equal(await writer.read(["h", "holder.json"]), undefined);
  await assert.rejects(writer.create(["..", "x"], "x"), { code: "answer_location_invalid" });
});
