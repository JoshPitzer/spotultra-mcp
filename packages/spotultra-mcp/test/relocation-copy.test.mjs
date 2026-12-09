import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import test, { mock } from "node:test";
import { temporary } from "./corpus-fixture.mjs";

const settings = JSON.parse(await fs.readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const relocationSettings = JSON.parse(await fs.readFile(new URL("../config/data/relocation.json", import.meta.url), "utf8"));
const failure = (code) => Object.assign(new Error(code), { code });
const behaviour = { dropOne: false, keepSource: false };

mock.module("node:fs/promises", {
  namedExports: {
    ...fs,
    rename: async () => { throw failure("EXDEV"); },
    cp: async (from, to, options) => {
      await fs.cp(from, to, options);
      if (behaviour.dropOne) await fs.rm(join(to, settings.data.catalog_directory, "model.json"));
    },
    rm: async (path, options) => {
      if (behaviour.keepSource && !options?.force) throw failure("EBUSY");
      return fs.rm(path, options);
    },
  },
});

const { relocate } = await import("../dist/presentation/relocation.js");

async function source(t) {
  const directory = await temporary(t, "spotultra-relocation-copy-");
  const from = join(directory, "first", settings.data.directory);
  const to = join(directory, "second", settings.data.directory);
  await fs.mkdir(join(from, settings.data.catalog_directory), { recursive: true });
  await fs.mkdir(join(from, settings.data.corpus_directory, ".git"), { recursive: true });
  await fs.writeFile(join(from, settings.data.catalog_directory, "model.json"), "{}");
  await fs.writeFile(join(from, settings.data.corpus_directory, ".git", "HEAD"), "ref: refs/heads/main\n");
  const input = { from, to, record: join(directory, "data-location.json"), program: "node cli.mjs", choice: "move", layout: settings.data, flags: settings.cli.flags, reasons: settings.data_messages.reasons };
  return { from, to, input };
}

test("across drives the folder is copied, checked file by file and then removed", async (t) => {
  Object.assign(behaviour, { dropOne: false, keepSource: false });
  const f = await source(t);
  const { moved } = await relocate(f.input);
  assert.equal(moved.method, "copied");
  assert.equal(moved.old_folder, "removed");
  assert.equal(await fs.readFile(join(f.to, settings.data.catalog_directory, "model.json"), "utf8"), "{}");
  assert.equal(await fs.readFile(join(f.to, settings.data.corpus_directory, ".git", "HEAD"), "utf8"), "ref: refs/heads/main\n");
  await assert.rejects(fs.stat(f.from), { code: "ENOENT" });
});

test("a copy that misses a file is discarded and the source is kept", async (t) => {
  Object.assign(behaviour, { dropOne: true, keepSource: false });
  const f = await source(t);
  await assert.rejects(relocate(f.input), { code: relocationSettings.refusals.incomplete.code });
  await assert.rejects(fs.stat(f.to), { code: "ENOENT" });
  assert.equal(await fs.readFile(join(f.from, settings.data.catalog_directory, "model.json"), "utf8"), "{}");
});

test("a source that cannot be removed after a checked copy is reported for cleanup", async (t) => {
  Object.assign(behaviour, { dropOne: false, keepSource: true });
  const f = await source(t);
  const { moved } = await relocate(f.input);
  assert.equal(moved.old_folder, "left_behind");
  assert.ok(moved.next_step.includes(f.from));
  assert.equal(await fs.readFile(join(f.to, settings.data.catalog_directory, "model.json"), "utf8"), "{}");
});
