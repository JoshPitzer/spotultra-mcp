import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { corpusInspector } from "../dist/composition/corpus.js";
import { checkCorpus, corpusStatus, setupCorpus, updateCorpus } from "../dist/data/corpus.js";
import { quoteArgument } from "../dist/shared/launcher.js";
import { addOperation, corpusRegistry, listening, npmEnvironment, temporary, write } from "./corpus-fixture.mjs";

const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const settings = runtime.corpus, directory = runtime.data.corpus_directory;
const program = "spotultra-mcp";

function use(url) {
  for (const name of Object.keys(process.env)) if (/^npm_config_/iu.test(name)) delete process.env[name];
  Object.assign(process.env, npmEnvironment(process.env, url));
}

async function place(t, options) {
  const registry = await corpusRegistry(t, options);
  use(registry.url);
  const data = await temporary(t, "spotultra-data-");
  const installed = join(data, directory);
  const setup = (extra = {}) => setupCorpus({ data_root: data, directory, update: false, program, settings, inspector: corpusInspector, ...extra });
  const maintenance = (extra = {}) => ({ configuration: { settings: { corpus: settings }, corpus_root: installed, corpus_source: "installed", data_home: data, ...extra }, program, inspector: corpusInspector });
  return { registry, data, installed, setup, maintenance };
}

const versionOf = async (root) => JSON.parse(await readFile(join(root, "package.json"), "utf8")).version;

test("setup installs the latest version and leaves it alone until an update is asked for", async (t) => {
  const { registry, data, installed, setup } = await place(t);
  const first = await setup();
  assert.equal(first.state, "installed", JSON.stringify(first));
  assert.deepEqual([first.version, first.operations, first.path], ["0.1.0", 2, installed]);
  assert.deepEqual(await readdir(data), [directory]);
  assert.equal((await readdir(installed)).includes("node_modules"), false);
  await addOperation(registry.root, "onelake", "3");
  await registry.publish("0.2.0");
  assert.equal((await setup()).state, "left_alone");
  assert.equal(await versionOf(installed), "0.1.0");
  const updated = await setup({ update: true });
  assert.deepEqual([updated.state, updated.previous, updated.version], ["updated", "0.1.0", "0.2.0"], JSON.stringify(updated));
  assert.ok((await readdir(installed)).includes("onelake"));
  assert.equal((await setup({ update: true })).state, "current");
  assert.deepEqual(await readdir(data), [directory]);
});

test("a corpus installed at a version stays there, one installed from a tag follows the tag, and an unknown version changes nothing", async (t) => {
  const { registry, data, installed, setup, maintenance } = await place(t);
  assert.equal((await setup({ version: "9.9.9" })).error.code, "corpus_version_unknown");
  assert.deepEqual(await readdir(data), []);
  await setup({ version: "0.1.0" });
  await registry.publish("0.2.0");
  await registry.publish("0.3.0", "next");
  assert.equal((await updateCorpus(maintenance())).state, "current");
  assert.equal((await setup({ update: true, version: "next" })).version, "0.3.0");
  await registry.publish("0.4.0", "next");
  assert.equal((await updateCorpus(maintenance())).version, "0.4.0");
  assert.equal(await versionOf(installed), "0.4.0");
});

test("an update reports the operations added, removed, changed and retired", async (t) => {
  const { registry, setup, maintenance } = await place(t, { planes: { fabric: ["1", "4"], "power-bi": ["2"] } });
  await setup();
  await addOperation(registry.root, "fabric", "5");
  await write(registry.root, "fabric/1/search-terms.md", "changed\n");
  const index = JSON.parse(await readFile(join(registry.root, "index.json"), "utf8"));
  delete index.ids["power-bi"];
  index.ids.fabric[4] = { retired: { removed_on: "2026-10-01", evidence: "Removed by Microsoft.", replaced_by: [{ operation: "fabric/1" }] } };
  await write(registry.root, "index.json", JSON.stringify(index));
  await write(registry.root, "fabric/4/search-terms.md", "retired\n");
  await rm(join(registry.root, "power-bi"), { recursive: true });
  await registry.publish("0.2.0");
  const result = await updateCorpus(maintenance());
  assert.equal(result.state, "updated", JSON.stringify(result));
  assert.deepEqual(result.changes.examples, { added: ["fabric/5"], removed: ["power-bi/2"], changed: ["fabric/1"], retired: ["fabric/4"] });
  assert.match(result.message, /1 operations added, 1 removed, 1 changed and 1 retired by Microsoft/u);
});

test("a check previews an update without changing the corpus, and status then reports it without asking npm", async (t) => {
  const { registry, data, installed, setup, maintenance } = await place(t);
  await setup();
  assert.equal((await checkCorpus(maintenance())).state, "up_to_date");
  await addOperation(registry.root, "onelake", "3");
  await registry.publish("0.2.0");
  const found = await checkCorpus(maintenance());
  assert.deepEqual([found.state, found.applicable, found.installed, found.available, found.changes.added], ["update_available", true, "0.1.0", "0.2.0", 1], JSON.stringify(found));
  assert.equal(await versionOf(installed), "0.1.0");
  assert.deepEqual(await readdir(data), [directory]);
  use(undefined);
  const status = await corpusStatus(maintenance().configuration, corpusInspector, program);
  assert.deepEqual([status.state, status.package, status.version, status.requested_version, status.update.available_version, status.update.update_available], ["ready", settings.package, "0.1.0", "latest", "0.2.0", true]);
  assert.match(status.next_step, /corpus update/u);
});

test("local changes are named and never discarded", async (t) => {
  const { registry, installed, setup, maintenance } = await place(t);
  await setup();
  await registry.publish("0.2.0");
  await write(installed, "fabric/1/search-terms.md", "edited locally");
  await write(installed, "notes.txt", "mine");
  const check = await checkCorpus(maintenance());
  assert.deepEqual([check.state, check.applicable], ["update_available", false]);
  assert.match(check.message, /has local changes/u);
  const update = await updateCorpus(maintenance());
  assert.equal(update.error.code, "corpus_local_changes");
  assert.deepEqual(update.error.files, ["fabric/1/search-terms.md", "notes.txt"]);
  assert.equal(await readFile(join(installed, "fabric/1/search-terms.md"), "utf8"), "edited locally");
  assert.equal(await versionOf(installed), "0.1.0");
});

test("a folder setup did not install is never replaced", async (t) => {
  const { installed, setup, maintenance } = await place(t);
  await mkdir(installed);
  await writeFile(join(installed, "keep.txt"), "mine");
  assert.equal((await setup({ update: true })).error.code, "corpus_not_installed_by_setup");
  assert.equal((await checkCorpus(maintenance())).error.code, "corpus_not_installed_by_setup");
  assert.deepEqual(await readdir(installed), ["keep.txt"]);
});

test("a version this build cannot read is never installed and never replaces a working one", async (t) => {
  const { registry, data, installed, setup, maintenance } = await place(t);
  await setup();
  await write(registry.root, "index.json", "{");
  await registry.publish("0.2.0");
  const update = await updateCorpus(maintenance());
  assert.equal(update.error.code, "corpus_update_invalid", JSON.stringify(update));
  assert.equal(await versionOf(installed), "0.1.0");
  await rm(installed, { recursive: true });
  assert.equal((await setup()).error.code, "corpus_invalid");
  assert.deepEqual(await readdir(data), []);
});

test("a registry that refuses, cannot be reached or does not answer is reported with its reason, and nothing is changed", async (t) => {
  const { data, setup } = await place(t);
  const denied = await listening(t, (_request, response) => { response.writeHead(403); response.end("{}"); });
  const silent = await listening(t, () => {});
  for (const [url, reason, extra] of [[denied, "access"], [undefined, "network"], [silent, "timeout", { settings: { ...settings, timeout_ms: 1500 } }]]) {
    use(url);
    const result = await setup(extra);
    assert.equal(result.error.code, "corpus_retrieve_failed", JSON.stringify(result));
    assert.equal(result.error.reason, reason, JSON.stringify(result));
    assert.ok(result.error.message.includes(`setup --data-home ${quoteArgument(data)}`), result.error.message);
    assert.deepEqual(await readdir(data), []);
  }
});

test("a corpus that is missing or comes from elsewhere is described, not replaced", async (t) => {
  const { data, setup, maintenance } = await place(t);
  const absent = await checkCorpus(maintenance());
  assert.equal(absent.state, "not_installed");
  assert.ok(absent.message.includes(`setup --data-home ${quoteArgument(data)}`) && absent.message.includes(settings.package), absent.message);
  assert.equal((await updateCorpus(maintenance({ corpus_root: data, corpus_source: "option" }))).state, "not_managed");
  const missing = await corpusStatus(maintenance({ corpus_root: join(data, "nowhere"), corpus_source: "option" }).configuration, corpusInspector, program);
  assert.equal(missing.state, "missing");
  assert.match(missing.next_step, /does not exist/u);
  await setup();
  const external = await corpusStatus(maintenance({ corpus_source: "option" }).configuration, corpusInspector, program);
  assert.equal(external.state, "ready");
  assert.equal("version" in external, false);
});
