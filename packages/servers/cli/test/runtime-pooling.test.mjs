import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createCorpusExecutor, loadOperationCorpus } from "@spotultra/server-core";
import { createCliRuntime } from "../dist/src/runtime.js";
import { context, corpusRoot, dataFolder, guid } from "./support/harness.mjs";
import { replaceFetch } from "../../../../test/support/process.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const entry = corpus.catalog.entry("fabric/113");
const workspace = guid(10);
const request = { plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256, values: { "path:workspaceId": workspace } };
const credentials = { acquire: async () => "token" };

async function setup(t) {
  const data = await dataFolder(t);
  const agents = [];
  const signals = [];
  const fetch = async (_url, init) => {
    agents.push(init.dispatcher);
    signals.push(init.signal);
    return new Response(JSON.stringify({ id: workspace, displayName: "Sales", description: "", type: "Workspace" }), { headers: { "content-type": "application/json" } });
  };
  replaceFetch(t, fetch);
  const cli = await createCliRuntime({ corpus_root: corpusRoot, catalog_root: data.catalog, downloads_root: data.downloads, credentials, invocation: async () => context, redact: (value) => value });
  t.after(() => cli.close());
  const send = () => cli.environment.sessions.withSession(undefined, async ({ executor, context }) => {
    t.mock.method(executor, "close");
    const reply = await executor.send(request, context);
    assert.equal(reply.outcome, "succeeded", reply.text);
    return executor;
  });
  return { cli, data, agents, signals, fetch, send };
}

test("sequential CLI sessions alone share the runtime's pool while each executor is independently disposed", async (t) => {
  const { cli, agents, send } = await setup(t);
  const first = await send();
  const agent = agents[0];
  assert.equal(agent.closed, false);
  const second = await send();
  assert.notEqual(first, second);
  assert.equal(agents[1], agent);
  assert.equal(agent.closed, false);
  for (const executor of [first, second]) {
    assert.equal(executor.close.mock.callCount(), 1);
    const reply = await executor.send(null, context);
    assert.equal(reply.code, "invalid_input");
  }
  assert.equal(agents.length, 2, "invalid calls on disposed session executors do not dispatch");
  await Promise.all([cli.close(), cli.close()]);
  assert.equal(agent.closed, true);
  const later = await setup(t);
  await later.send();
  assert.notEqual(later.agents[0], agent);
  await later.cli.close();
  assert.equal(later.agents[0].closed, true);
});

for (const firstClosed of ["CLI runtime", "other executor"]) {
  test(`CLI pooling coexists with another executor when ${firstClosed} closes first`, async (t) => {
    const { cli, data, agents, fetch, send } = await setup(t);
    const other = createCorpusExecutor({ corpus, downloads_root: data.downloads, credentials });
    t.after(() => other.close());
    await send();
    const reply = await other.send(request, context);
    assert.equal(reply.outcome, "succeeded", reply.text);
    const agent = agents[0];
    assert.equal(agents[1], agent);
    if (firstClosed === "CLI runtime") {
      await cli.close();
      assert.equal(agent.closed, false);
      assert.equal((await other.send(request, context)).outcome, "succeeded");
      assert.equal(agents.at(-1), agent);
      await other.close();
    } else {
      await other.close();
      assert.equal(agent.closed, false);
      await send();
      assert.equal(agents.at(-1), agent);
      await cli.close();
    }
    assert.equal(agent.closed, true);
  });
}

test("runtime pool release follows active session cleanup and repeated close still drains later accepted work", async (t) => {
  const { cli, agents, signals } = await setup(t);
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(() => finish.resolve());
  const session = cli.environment.sessions.withSession(undefined, async ({ executor, context }) => {
    const reply = await executor.send(request, context);
    assert.equal(reply.outcome, "succeeded", reply.text);
    entered.resolve();
    await finish.promise;
  });
  await Promise.race([entered.promise, session.then(() => assert.fail("session finished before its gate"))]);
  let closed = false;
  const closing = Promise.all([cli.close(), cli.close()]).then(() => { closed = true; });
  await setImmediate();
  assert.equal(closed, false);
  assert.equal(agents[0].closed, false);
  assert.ok(signals.every((signal) => !signal.aborted));
  finish.resolve();
  await session;
  await closing;
  assert.equal(agents[0].closed, true);
  const later = Promise.withResolvers();
  t.after(() => later.resolve());
  const work = cli.run(() => later.promise);
  let drained = false;
  const repeated = cli.close().then(() => { drained = true; });
  await setImmediate();
  assert.equal(drained, false);
  later.resolve();
  await work;
  await repeated;
  assert.equal(agents[0].closed, true);
});
