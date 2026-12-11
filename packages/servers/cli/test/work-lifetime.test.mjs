import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { cliServer } from "../dist/src/index.js";
import { createCliRuntime } from "../dist/src/runtime.js";
import { parseSubject } from "../dist/src/layout/paths.js";
import { createWorkDispatcher } from "../dist/src/dispatch.js";
import { completed } from "../dist/src/work/steps.js";
import { CliWorkLifetime } from "../dist/src/work/lifetime.js";
import { bodyOf, context, corpusRoot, dataFolder, errors, guid, json, project, projectAnswers, readJson, tenant, writeJson } from "./support/harness.mjs";
import { join } from "node:path";

const gate = () => Promise.withResolvers();
async function pending(promises) {
  let finished = false;
  void Promise.all(promises).then(() => { finished = true; });
  await setImmediate();
  assert.equal(finished, false, "close must retain owned work");
}
async function runtime(t) {
  const data = await dataFolder(t);
  const cli = await createCliRuntime({ corpus_root: corpusRoot, catalog_root: data.catalog, downloads_root: data.downloads, credentials: { acquire: async () => "token" }, invocation: async () => context, redact: (value) => value });
  t.after(() => cli.close());
  return { cli, data };
}
const definitions = [{ key: "start", name: "start", status_tool: "status" }, { key: "status", name: "status" }];
const signal = () => new AbortController().signal;

test("close owns dispatcher admission before registration and preserves closed invocation policy", async (t) => {
  const { cli, data } = await runtime(t);
  const subject = project();
  const entered = gate(), release = gate(), working = gate(), finish = gate();
  const lock = cli.environment.locks.hold(parseSubject(subject, "subject"), async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  const dispatch = createWorkDispatcher(definitions, { start: { reads: true, async work() { working.resolve(); await finish.promise; return completed(); } } }, cli);
  const call = dispatch("start", { subject }, signal());
  const closing = [cli.close(), cli.close()];
  await pending(closing);
  await assert.rejects(cli.environment.invocation(), { code: errors.closed.code });
  release.resolve();
  await lock;
  const reply = await call;
  assert.equal(reply.status, "running");
  await working.promise;
  await pending(closing);
  finish.resolve();
  await Promise.all(closing);
  const outcome = await readJson(join(projectAnswers(data, subject), "outcome.json"));
  assert.equal(outcome.steps[1].status, "completed");
  assert.equal((await dispatch("status", { subject, run_id: reply.run_id, step: 1 }, signal())).status, "completed");
  await cli.close();
});

test("close follows recovery into resumed work under the same key and waits for persistence", async (t) => {
  const { cli, data } = await runtime(t);
  const subject = project();
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "recover", steps: { 1: { tool: "start", status: "running", files: [], values: {}, handle: {}, status_tool: "status", wait_seconds: 10 } } });
  const checking = gate(), checked = gate(), resumed = gate(), finish = gate();
  const dispatch = createWorkDispatcher(definitions, { start: {
    reads: false, work: async () => { throw new Error("must resume"); },
    async settle() { checking.resolve(); await checked.promise; return { resume: async () => { resumed.resolve(); await finish.promise; return completed({ recovered: true }); } }; },
  } }, cli);
  const call = dispatch("status", { subject, run_id: "recover", step: 1 }, signal());
  await checking.promise;
  const closing = [cli.close(), cli.close()];
  checked.resolve();
  await resumed.promise;
  await call;
  await pending(closing);
  finish.resolve();
  await Promise.all(closing);
  const outcome = await readJson(join(projectAnswers(data, subject), "outcome.json"));
  assert.equal(outcome.steps[1].status, "completed");
  assert.deepEqual(outcome.steps[1].values, { recovered: true });
});

test("lifetime retains displaced work and drains rejection without aborting either entry", async () => {
  const lifetime = new CliWorkLifetime();
  const first = gate(), second = gate();
  const signals = [];
  const older = lifetime.add("same", async (signal) => { signals.push(signal); await first.promise; throw new Error("failed"); });
  const rejected = assert.rejects(older, /failed/);
  const newer = lifetime.add("same", async (signal) => { signals.push(signal); await second.promise; });
  const closing = lifetime.drain();
  second.resolve();
  await newer;
  assert.equal(lifetime.holds("same"), false);
  await pending([closing]);
  assert.equal(signals.every((signal) => !signal.aborted), true);
  first.resolve();
  await rejected;
  await closing;
  await lifetime.drain();
});

test("production authored handle close waits for background result without cancelling its request", async (t) => {
  const data = await dataFolder(t);
  const entered = gate(), release = gate();
  const workspace = guid(10);
  let remoteSignal;
  const fake = tenant({ "fabric/113": async () => { entered.resolve(); await release.promise; return json(bodyOf("fabric/113", 200, { id: workspace, displayName: "Sales", type: "Workspace" })); } });
  t.mock.method(globalThis, "fetch", (input, init) => { remoteSignal = init?.signal; return fake.fetch(input, init); });
  const started = await cliServer.start({ corpus_root: corpusRoot, catalog_root: data.catalog, downloads_root: data.downloads, credentials: { acquire: async () => "token" }, invocation: async () => context, redact: (value) => value });
  const client = new Client({ name: "lifetime-test", version: "0.0.0" });
  const server = started.createServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { release.resolve(); await client.close(); await started.close(); });
  const subject = project();
  const reply = JSON.parse((await client.callTool({ name: "read_workspace", arguments: { subject, workspace } })).content[0].text);
  assert.equal(reply.status, "running");
  await entered.promise;
  const closing = [started.close(), started.close()];
  await pending(closing);
  assert.equal(remoteSignal?.aborted, false);
  release.resolve();
  await Promise.all(closing);
  const outcome = await readJson(join(projectAnswers(data, subject), "outcome.json"));
  assert.equal(outcome.steps[1].status, "completed");
  assert.ok(outcome.steps[1].files.length > 0);
});


test("closing an idle runtime does not wait for another owner's work", async (t) => {
  const { cli } = await runtime(t);
  const other = new CliWorkLifetime();
  const release = gate();
  let signal;
  const work = other.add("unrelated", async (held) => { signal = held; await release.promise; });
  try {
    await cli.close();
    assert.equal(other.holds("unrelated"), true);
    assert.equal(signal.aborted, false);
  } finally {
    release.resolve();
    await work;
  }
});
