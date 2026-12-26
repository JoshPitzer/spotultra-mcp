import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { Agent } from "undici";
import { corpusExecutor } from "./support/corpus-executor.mjs";
import { loadOperationCorpus } from "../dist/src/index.js";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const corpus = await loadOperationCorpus({ corpus_root: process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url))) });
const entry = corpus.catalog.entry("fabric/113");
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const workspace = "00000000-0000-4000-8000-000000000010";
const values = { "path:workspaceId": workspace };
const target = { plane: entry.provider, id: entry.reference_id, values };
const request = { ...target, operation_sha256: entry.contract_sha256 };
const body = { id: workspace, displayName: "Sales", description: "", type: "Workspace" };
const response = () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

function setup(t, fetch = async () => response(), sleep) {
  const root = mkdtempSync(join(tmpdir(), "retained-invocation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agents = [];
  const signals = [];
  const input = { corpus, downloads_root: root, credentials: { acquire: async () => "token" }, sleep, fetch: async (url, init) => {
    agents.push(init.dispatcher);
    signals.push(init.signal);
    return fetch(url, init, agents.length);
  } };
  const owner = corpusExecutor(t, input);
  t.after(() => owner.close());
  return { owner, agents, signals, input };
}

async function composed(owner, given = target) {
  const result = await owner.invoker.compose(given);
  assert.ok(result.composed, JSON.stringify(result.error));
  return result.composed;
}

test("recognized invocations retained after close preserve normal read results across repeated scoped owners", async (t) => {
  const { owner, agents } = setup(t);
  assert.equal((await owner.send(request, context)).outcome, "succeeded");
  const invocation = await composed(owner);
  const expected = await owner.invoker.send(invocation, context, undefined, {});
  assert.deepEqual(expected, { status: "completed", sent: true, http_status: 200, body, headers: { "content-type": "application/json" }, complete: true });
  const original = agents[0];
  await owner.close();
  assert.equal(original.closed, true);
  for (let i = 0; i < 2; i++) {
    const reply = await owner.invoker.send(invocation, context, undefined, {});
    assert.deepEqual(reply, expected);
    const scoped = agents.at(-1);
    assert.notEqual(scoped, original);
    assert.equal(scoped.closed, true);
    if (i > 0) assert.notEqual(scoped, agents.at(-2));
  }
  assert.equal(agents.length, 4);
  await owner.close();
});

test("overlapping retained invocations pool with another owner and release only after the last call ends", async (t) => {
  const entered = [Promise.withResolvers(), Promise.withResolvers()];
  const release = [Promise.withResolvers(), Promise.withResolvers()];
  const { owner, agents, input } = setup(t, async (_url, _init, number) => {
    if (number > 1) {
      entered[number - 2].resolve();
      await release[number - 2].promise;
    }
    return response();
  });
  const invocation = await composed(owner);
  await owner.close();
  const other = corpusExecutor(t, input);
  t.after(() => other.close());
  t.after(() => { for (const gate of release) gate.resolve(); });
  assert.equal((await other.send(request, context)).outcome, "succeeded");
  const first = owner.invoker.send(invocation, context, undefined, {});
  const second = owner.invoker.send(invocation, context, undefined, {});
  await Promise.all(entered.map((gate) => gate.promise));
  const agent = agents[0];
  assert.ok(agents.every((candidate) => candidate === agent));
  await other.close();
  assert.equal(agent.closed, false);
  release[0].resolve();
  assert.equal((await Promise.race([first, second])).status, "completed");
  assert.equal(agent.closed, false);
  release[1].resolve();
  assert.deepEqual((await Promise.all([first, second])).map((reply) => reply.status), ["completed", "completed"]);
  assert.equal(agent.closed, true);
});

for (const failure of ["fetch", "decode"]) {
  test(`a retained invocation releases its scoped owner after ${failure} failure and a later call still succeeds`, async (t) => {
    const { owner, agents } = setup(t, async (_url, _init, number) => {
      if (number > 1) return response();
      if (failure === "fetch") throw new Error("unavailable");
      return new Response("invalid", { headers: { "content-type": "application/json" } });
    });
    const invocation = await composed(owner);
    await owner.close();
    const reply = await owner.invoker.send(invocation, context, undefined, {});
    assert.equal(agents.length, 1);
    assert.equal(reply.status, "failed");
    assert.equal(reply.sent, true);
    assert.equal(reply.error.code, failure === "fetch" ? "api_unavailable" : "api_response_invalid");
    assert.equal(agents[0].closed, true);
    assert.equal((await owner.invoker.send(invocation, context, undefined, {})).status, "completed");
    assert.notEqual(agents[1], agents[0]);
    assert.equal(agents[1].closed, true);
  });
}

test("invalid, unknown and already cancelled calls after close allocate no scoped dispatcher and retain no-send evidence", async (t) => {
  const { owner, agents } = setup(t);
  const invocation = await composed(owner);
  await owner.close();
  const close = t.mock.method(Agent.prototype, "close");
  assert.equal((await owner.send(null, context)).code, "invalid_input");
  assert.deepEqual(await owner.invoker.send({}, context, undefined, {}), { status: "refused", sent: false, error: { code: "digest_unknown_or_expired" } });
  const abort = new AbortController();
  abort.abort();
  const reply = await owner.invoker.send(invocation, context, abort.signal, {});
  assert.equal(reply.sent, false);
  assert.equal(reply.status, "refused");
  assert.equal(reply.error.code, "operation_cancelled");
  assert.equal(reply.error.request_attempted, undefined);
  const direct = await owner.send(request, context, abort.signal);
  assert.equal(direct.code, "operation_cancelled");
  assert.equal(direct.metrics.count, 0);
  assert.equal(agents.length, 0);
  assert.equal(close.mock.callCount(), 0);
});

test("caller cancellation during a retained invocation keeps its original signal policy and releases the scoped dispatcher", async (t) => {
  const entered = Promise.withResolvers();
  const { owner, agents } = setup(t, async (_url, init) => {
    entered.resolve();
    await new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
    return response();
  });
  const invocation = await composed(owner);
  await owner.close();
  const abort = new AbortController();
  const pending = owner.invoker.send(invocation, context, abort.signal, {});
  await entered.promise;
  abort.abort();
  const reply = await pending;
  assert.equal(reply.sent, true);
  assert.equal(reply.error.code, "operation_timeout_or_cancelled");
  assert.equal(reply.error.request_attempted, true);
  assert.equal(agents.length, 1);
  assert.equal(agents[0].closed, true);
});

test("a retained invocation keeps one scoped owner across service waits and closes it after the retry completes", async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { owner, agents, signals } = setup(t, async (_url, _init, number) => number === 1
    ? new Response("{}", { status: 429, headers: { "content-type": "application/json", "retry-after": "1" } })
    : response(), async () => { entered.resolve(); await release.promise; });
  const invocation = await composed(owner);
  await owner.close();
  const pending = owner.invoker.send(invocation, context, undefined, {});
  await entered.promise;
  await owner.close();
  await setImmediate();
  assert.equal(agents[0].closed, false);
  assert.equal(signals[0].aborted, false);
  release.resolve();
  assert.equal((await pending).status, "completed");
  assert.equal(agents.length, 2);
  assert.equal(agents[0], agents[1]);
  assert.equal(agents[0].closed, true);
});
