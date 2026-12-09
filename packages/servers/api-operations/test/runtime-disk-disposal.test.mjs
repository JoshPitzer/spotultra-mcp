import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import * as core from "@spotultra/server-core";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";

let state;
const corpus = planningCorpus();
mock.module("@spotultra/server-core", { namedExports: {
  ...core,
  loadOperationCorpus: async () => ({ catalog: { list: () => [] }, sources: {} }),
  createCorpusExecutor: () => ({ invoker: state.invoker, async close() { state.executorClosed = true; } }),
  createReplacingWriter(root) {
    const writer = core.createReplacingWriter(root);
    const current = state;
    return { ...writer,
      async read(path) {
        if (current.gateRead?.(path)) { current.path = join(root, ...path); current.entered.resolve(); await current.release.promise; }
        return writer.read(path);
      },
      async create(path, content) {
        if (current.gateCreate?.(path)) { current.entered.resolve(); await current.release.promise; }
        return writer.create(path, content);
      },
      async delete(path) {
        if (current.failDelete?.(path)) throw current.failure;
        return writer.delete(path);
      },
    };
  },
} });
mock.module("../dist/src/composition/layers.js", { namedExports: { loadApiLayers: async () => ({ kin: corpus.kin, gaps: {} }) } });
mock.module("../dist/src/composition/planning.js", { namedExports: { createPlanningCorpus: () => corpus } });
const { createRunDisk } = await import("../dist/src/runs/index.js");
const { createApiOperationsRuntime } = await import("../dist/src/runtime.js");

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "runtime-disk-disposal-"));
  state = { entered: Promise.withResolvers(), release: Promise.withResolvers(), executorClosed: false,
    invoker: fakeInvoker(listHandlers({ "fabric/46": () => completed({ value: [{ id: "s1", displayName: "Test" }] }) })),
  };
  t.after(async () => { state.release.resolve(); await rm(root, { recursive: true, force: true }); });
  return root;
}

async function pending(promise) {
  let settled = false;
  void promise.then(() => { settled = true; }, () => { settled = true; });
  await setImmediate();
  assert.equal(settled, false);
}

test("public runtime close waits for an eviction release already absent from the holder set after 33 completed runs", async (t) => {
  const root = await setup(t);
  let gated = false;
  state.gateRead = (path) => path.at(-1) === "holder.json" && !gated && (gated = true);
  const runtime = await createApiOperationsRuntime({ corpus_root: "/unused", downloads_root: root, runs_root: root, credentials: {}, invocation: async () => context });
  const goal = { operations: ["fabric/46"] };
  const plan = await buildPlan(corpus, parsePlanRequest({ goal }));
  for (let index = 0; index < 33; index++) {
    assert.equal((await runtime.runner.handle({ goal, plan_sha256: plan.plan_sha256 }, context, new AbortController().signal)).status, "completed");
  }
  await state.entered.promise;
  const closing = runtime.close();
  assert.equal(runtime.close(), closing);
  await pending(closing);
  assert.equal(state.executorClosed, false);
  assert.ok(await stat(state.path));
  const other = createRunDisk(root);
  const runId = state.path.split("/").at(-2);
  assert.equal(await other.hold(runId), false);
  state.release.resolve();
  await closing;
  assert.equal(state.executorClosed, true);
  assert.equal(await other.hold(runId), true);
  await other.releaseAll();
});

test("releaseAll drains an expired removal already started without a holder", async (t) => {
  const root = await setup(t);
  const disk = createRunDisk(root);
  const id = "a".repeat(32);
  await disk.record(id, () => ({ run_id: id, owner: "owner", answers: {}, plan_sha256: "digest", status: "completed", written_at: 0, stopped_at: 0 }));
  state.gateRead = (path) => path.at(-1) === "run.json";
  const removing = disk.remove(id, Infinity);
  await state.entered.promise;
  const closing = disk.releaseAll();
  await pending(closing);
  state.release.resolve();
  await closing;
  await removing;
  assert.deepEqual(await disk.records(), []);
});

test("releaseAll includes a claim queued before it but not yet represented as a holder", async (t) => {
  const root = await setup(t);
  const disk = createRunDisk(root);
  state.gateCreate = () => true;
  const id = "a".repeat(32);
  const holding = disk.hold(id);
  await state.entered.promise;
  const closing = disk.releaseAll();
  await pending(closing);
  state.release.resolve();
  await closing;
  assert.equal(await holding, true);
  state.gateCreate = undefined;
  const other = createRunDisk(root);
  assert.equal(await other.hold(id), true);
  await other.releaseAll();
});

test("a release failure does not let releaseAll finish before other releases settle", async (t) => {
  const root = await setup(t);
  const disk = createRunDisk(root);
  const first = "a".repeat(32);
  const second = "b".repeat(32);
  await disk.hold(first);
  await disk.hold(second);
  state.failure = new Error("holder delete failed");
  state.failDelete = (path) => path[0] === first;
  state.gateRead = (path) => path[0] === second;
  const closing = disk.releaseAll();
  const rejected = assert.rejects(closing, (error) => error === state.failure);
  await state.entered.promise;
  await pending(closing);
  state.release.resolve();
  await rejected;
  assert.equal(await stat(join(root, second, "holder.json")).then(() => true, () => false), false);
});
