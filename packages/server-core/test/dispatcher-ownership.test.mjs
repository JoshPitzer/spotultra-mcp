import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createOperationExecutor as assembleExecutor } from "../dist/src/execution/index.js";
import { requestMember } from "../dist/src/sources/index.js";
import { acquireDispatcher } from "../dist/src/execution/dispatcher.js";
import { createCorpusExecutor, executorSettings, loadOperationCorpus } from "../dist/src/index.js";
import { createOperationExecutor } from "../dist/src/assembly/executor.js";
import { createDownloadWriter } from "../dist/src/storage/downloads.js";

const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const workspace = "00000000-0000-4000-8000-000000000010";
const values = { "path:workspaceId": workspace };
const response = () => new Response(JSON.stringify({ id: workspace, displayName: "Sales", description: "", type: "Workspace" }), { headers: { "content-type": "application/json" } });
const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const corpus = await loadOperationCorpus({ corpus_root: process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url))) });
const entry = corpus.catalog.entry("fabric/113");
const request = { plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256, values };

function executor(t, fetch, corpusBased = false, sleep) {
  const root = mkdtempSync(join(tmpdir(), "dispatcher-ownership-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const credentials = { acquire: async () => "token" };
  const result = corpusBased
    ? createCorpusExecutor({ corpus, downloads_root: root, credentials, fetch, sleep })
    : createOperationExecutor({
      ...executorSettings,
      diagnostics: corpus.diagnostics,
      longRunning: corpus.catalog.longRunning,
      catalog: { resolve: async (provider, id) => corpus.catalog.entry(`${provider}/${id}`), readText: corpus.catalog.readText },
      credentials, fetch, sleep,
      downloads: createDownloadWriter(root),
    });
  t.after(() => result.close());
  return result;
}

test("public executor construction paths share the pool until the last owner closes and then recreate it", async (t) => {
  const agents = [];
  const fetch = async (_url, init) => { agents.push(init.dispatcher); return response(); };
  const first = executor(t, fetch);
  const second = executor(t, fetch, true);
  for (const owner of [first, second]) {
    const reply = await owner.send(request, context);
    assert.equal(reply.outcome, "succeeded", reply.text);
  }
  const agent = agents[0];
  assert.equal(agents[1], agent);
  let closes = 0;
  const originalClose = agent.close;
  t.mock.method(agent, "close", function (...args) {
    if (args.length === 0) closes += 1;
    return originalClose.apply(this, args);
  });
  const firstClose = first.close();
  assert.equal(first.close(), firstClose);
  await firstClose;
  assert.equal(closes, 0);
  assert.equal(agent.closed, false);
  assert.equal((await second.send(request, context)).outcome, "succeeded");
  assert.equal(agents.at(-1), agent);
  await second.close();
  await first.close();
  assert.equal(closes, 1);
  assert.equal(agent.closed, true);
  const later = executor(t, fetch, true);
  assert.equal((await later.send(request, context)).outcome, "succeeded");
  assert.notEqual(agents.at(-1), agent);
  await later.close();
  assert.equal(agents.at(-1).closed, true);
});

for (const path of ["send", "invoker.send"]) {
  test(`${path} keeps its admitted transport alive across shutdown and service waits`, async (t) => {
    const entered = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    const agents = [];
    const signals = [];
    const owner = executor(t, async (_url, init) => {
      agents.push(init.dispatcher);
      signals.push(init.signal);
      return agents.length === 1
        ? new Response("{}", { status: 429, headers: { "content-type": "application/json", "retry-after": "1" } })
        : response();
    }, false, async () => { entered.resolve(); await waiting.promise; });
    let pending;
    if (path === "send") pending = owner.send(request, context);
    else {
      const { composed, error } = await owner.invoker.compose({ plane: entry.provider, id: entry.reference_id, values });
      assert.ok(composed, JSON.stringify(error));
      pending = owner.invoker.send(composed, context, undefined, {});
    }
    await entered.promise;
    let closed = false;
    const closing = owner.close().then(() => { closed = true; });
    await setImmediate();
    assert.equal(closed, false);
    assert.equal(agents[0].closed, false);
    assert.equal(signals[0].aborted, false);
    waiting.resolve();
    await pending;
    await closing;
    assert.equal(agents.length, 2);
    assert.equal(agents[0], agents[1]);
    assert.equal(signals[1].aborted, false);
    assert.equal(agents[0].closed, true);
  });
}

test("last-owner close gracefully drains a real HTTP body and new owners use a fresh pool while it drains", async (t) => {
  const received = Promise.withResolvers();
  let finish;
  const server = createServer((_request, reply) => {
    reply.writeHead(200);
    reply.write("first");
    finish = () => reply.end("last");
    received.resolve();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const owner = acquireDispatcher();
  t.after(() => owner.close());
  const pending = fetch(`http://127.0.0.1:${server.address().port}/`, { dispatcher: owner.dispatcher });
  await received.promise;
  const reply = await pending;
  let closed = false;
  const closing = owner.close().then(() => { closed = true; });
  await setImmediate();
  assert.equal(closed, false);
  const later = acquireDispatcher();
  t.after(() => later.close());
  assert.notEqual(later.dispatcher, owner.dispatcher);
  finish();
  assert.equal(await reply.text(), "firstlast");
  await closing;
  assert.equal(owner.dispatcher.closed, true);
  assert.equal(later.dispatcher.closed, false);
});


test("write recovery reads accepted before and during close retain the last owner's dispatcher", async (t) => {
  const entered = [Promise.withResolvers(), Promise.withResolvers()];
  const release = [Promise.withResolvers(), Promise.withResolvers()];
  const agents = [];
  const signals = [];
  const refresh = corpus.catalog.entry("power-bi/184");
  const correlation = "00000000-0000-4000-8000-000000000011";
  const owner = assembleExecutor({
    ...executorSettings,
    catalog: { resolve: async (provider, id) => corpus.catalog.entry(`${provider}/${id}`), readText: corpus.catalog.readText },
    credentials: { acquire: async () => "token" },
    downloads: { write: () => assert.fail("unexpected download") },
    fetch: async (url, init) => {
      const index = agents.length;
      agents.push(init.dispatcher);
      signals.push(init.signal);
      assert.equal(init.method, "GET");
      assert.ok(String(url).endsWith("/refreshes/" + correlation));
      entered[index].resolve();
      await release[index].promise;
      return new Response('{"status":"Completed"}', { headers: { "content-type": "application/json" } });
    },
  }, requestMember, { issue: () => assert.fail("unexpected result"), read: () => undefined, close() {} }, {
    get: () => ({ token: "previous", active: false, correlation }),
    begin: () => assert.fail("unexpected write"), settle() {}, resolved() {}, close() {},
  });
  t.after(() => owner.close());
  t.after(() => { for (const gate of release) gate.resolve(); });
  const input = { plane: refresh.provider, id: refresh.reference_id, operation_sha256: refresh.contract_sha256, values: { "path:groupId": workspace, "path:datasetId": workspace } };
  const first = owner.send(input, context);
  await Promise.race([entered[0].promise, first.then((reply) => assert.fail(reply.text))]);
  let closed = false;
  const closing = owner.close().then(() => { closed = true; });
  const second = owner.send(input, context);
  await Promise.race([entered[1].promise, second.then((reply) => assert.fail(reply.text))]);
  release[0].resolve();
  assert.equal((await first).outcome, "succeeded");
  await setImmediate();
  assert.equal(closed, false);
  assert.equal(agents[0].closed, false);
  assert.equal(agents[1], agents[0]);
  assert.ok(signals.every((signal) => !signal.aborted));
  release[1].resolve();
  assert.equal((await second).outcome, "succeeded");
  await closing;
  assert.equal(agents[0].closed, true);
});

test("invoker.resume retains its dispatcher through a throttled Fabric poll during close", async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const agents = [];
  const owner = executor(t, async (url, init) => {
    agents.push(init.dispatcher);
    assert.equal(init.signal.aborted, false);
    if (agents.length === 1) return new Response("{}", { status: 429, headers: { "content-type": "application/json", "retry-after": "1" } });
    const body = String(url).endsWith("/result") ? { definition: { parts: [] } } : { status: "Succeeded" };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }, false, async (ms) => { if (ms === 1000) { entered.resolve(); await release.promise; } });
  t.after(() => release.resolve());
  const { composed, error } = await owner.invoker.compose({ plane: "fabric", id: "513", values: { ...values, "path:notebookId": workspace } });
  assert.ok(composed, JSON.stringify(error));
  const pending = owner.invoker.resume({ composed, status: 202, operation_id: workspace }, context, undefined, {});
  await Promise.race([entered.promise, pending.then((reply) => assert.fail(JSON.stringify(reply)))]);
  let closed = false;
  const closing = owner.close().then(() => { closed = true; });
  await setImmediate();
  assert.equal(closed, false);
  assert.equal(agents[0].closed, false);
  release.resolve();
  await pending;
  await closing;
  assert.equal(agents.length, 3);
  assert.ok(agents.every((agent) => agent === agents[0]));
  assert.equal(agents[0].closed, true);
});

test("a call admitted as the previous call drains keeps close waiting", async () => {
  const owner = acquireDispatcher();
  const firstGate = Promise.withResolvers();
  const secondGate = Promise.withResolvers();
  const first = owner.run(() => firstGate.promise);
  let closed = false;
  const closing = owner.close().then(() => { closed = true; });
  firstGate.resolve();
  let second;
  queueMicrotask(() => { second = owner.run(() => secondGate.promise); });
  await first;
  await setImmediate();
  assert.equal(closed, false);
  assert.equal(owner.dispatcher.closed, false);
  secondGate.resolve();
  await second;
  await closing;
  assert.equal(await owner.run(async () => "no I/O"), "no I/O");
  assert.throws(() => owner.getDispatcher(), { code: "ticket_store_closed" });
});


test("disposed public executors preserve validation and unrecognized invocation response envelopes", async (t) => {
  const owner = executor(t, () => assert.fail("disposed executor sent a request"));
  await owner.close();
  const reply = await owner.send(null, context);
  assert.equal(reply.outcome, "refused");
  assert.equal(reply.code, "invalid_input");
  assert.deepEqual(JSON.parse(reply.text), { code: "invalid_input", requests_attempted: 0, successful_write_response: false });
  for (const method of ["send", "resume"]) {
    const reply = method === "send"
      ? await owner.invoker.send({}, context, undefined, {})
      : await owner.invoker.resume({ composed: {} }, context, undefined, {});
    assert.deepEqual(reply, { status: "refused", sent: false, error: { code: "digest_unknown_or_expired" } });
  }
});
