import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as corpus from "./support/corpus.mjs";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));

test("live corpus support retains its named exports and neutral fixture behavior", async () => {
  assert.deepEqual(Object.keys(corpus).sort(), ["context", "corpusRoot", "corpusRuntime", "corpusSweep", "json", "readCorpusJson", "sharedRuntime", "signal", "sleep"].sort());
  assert.deepEqual(corpus.context, { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" });
  assert.equal(corpus.signal.aborted, false);
  assert.equal(await corpus.sleep(), undefined);
  const response = corpus.json({ value: [1, "two"] });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(await response.text(), '{"value":[1,"two"]}');
  const empty = corpus.json(undefined, 204);
  assert.equal(empty.body, null);
  assert.equal(empty.headers.get("content-type"), null);
  const overridden = corpus.json(null, 202, { "content-type": "custom/type", "x-test": "yes" });
  assert.equal(overridden.status, 202);
  assert.equal(overridden.headers.get("content-type"), "custom/type");
  assert.equal(overridden.headers.get("x-test"), "yes");
  assert.equal(await overridden.text(), "null");
});

test("live corpus support still fails on import when index.json is missing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "missing-test-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const url = new URL("./support/corpus.mjs", import.meta.url).href;
  const script = `try { await import(${JSON.stringify(url)}); process.exitCode = 1; } catch (error) { console.log(error.message); }`;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, [settings.corpus_environment_variable]: root }, encoding: "utf8" });
  assert.equal(output.trim(), settings.missing.replace("{path}", root).replace("{variable}", settings.corpus_environment_variable));
});

test("neutral fixtures share the original live entry point's exports", async () => {
  const fixtures = await import("./support/fixtures.mjs");
  assert.deepEqual(Object.keys(fixtures).sort(), ["context", "json", "signal", "sleep"]);
  for (const key of Object.keys(fixtures)) assert.equal(fixtures[key], corpus[key]);
});

test("neutral fixtures import without a corpus or runtime dependency", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "neutral-test-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const url = new URL("./support/fixtures.mjs", import.meta.url).href;
  const script = `import { mock } from "node:test"; mock.module(${JSON.stringify(new URL("../dist/src/index.js", import.meta.url).href)}, { namedExports: {} }); const fixtures = await import(${JSON.stringify(url)}); console.log(await fixtures.json({ ok: true }).text());`;
  const output = execFileSync(process.execPath, ["--experimental-test-module-mocks", "--input-type=module", "-e", script], { env: { ...process.env, [settings.corpus_environment_variable]: root }, encoding: "utf8" });
  assert.equal(output.trim(), '{"ok":true}');
});
