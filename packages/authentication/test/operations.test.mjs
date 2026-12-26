import assert from "node:assert/strict";
import test from "node:test";
import { GatewayError } from "@spotultra/gateway-core";
import { MsalOperationLane } from "../dist/operations.js";
import { deferred, gatewayCode, nextTurn } from "./fixtures/authentication.mjs";

test("MsalOperationLane runs operations in FIFO order with one active SDK call", async () => {
  const lane = new MsalOperationLane();
  const gates = Array.from({ length: 4 }, deferred);
  const starts = [];
  const completions = [];
  let active = 0;
  let maximum = 0;
  const jobs = gates.map((gate, index) => lane.run(new AbortController().signal, async () => {
    starts.push(index);
    active += 1;
    maximum = Math.max(maximum, active);
    await gate.promise;
    active -= 1;
    completions.push(index);
    return index;
  }));
  assert.deepEqual(starts, [0]);
  for (let index = 0; index < gates.length; index += 1) {
    gates[index].resolve();
    assert.equal(await jobs[index], index);
    assert.deepEqual(starts, Array.from({ length: Math.min(index + 2, gates.length) }, (_, item) => item));
  }
  assert.deepEqual(completions, [0, 1, 2, 3]);
  assert.equal(maximum, 1);
  assert.equal(active, 0);
});

test("MsalOperationLane removes a cancelled pending operation and advances to the next survivor", async () => {
  const lane = new MsalOperationLane();
  const gate = deferred();
  const queued = new AbortController();
  const starts = [];
  const first = lane.run(new AbortController().signal, () => gate.promise);
  const removed = lane.run(queued.signal, async () => starts.push("cancelled"));
  const rejected = assert.rejects(removed, gatewayCode("auth_cancelled"));
  const last = lane.run(new AbortController().signal, async () => starts.push("survivor"));
  queued.abort(new GatewayError("auth_cancelled", "Test cancellation."));
  await rejected;
  gate.resolve("first");
  assert.equal(await first, "first");
  await last;
  assert.deepEqual(starts, ["survivor"]);
});

test("MsalOperationLane rejects active cancellation immediately and retains the lane until SDK settlement", async () => {
  const lane = new MsalOperationLane();
  const gate = deferred();
  const active = new AbortController();
  const starts = [];
  const first = lane.run(active.signal, async () => {
    starts.push("first");
    return gate.promise;
  });
  const rejected = assert.rejects(first, gatewayCode("auth_cancelled"));
  const queued = lane.run(new AbortController().signal, async () => {
    starts.push("queued");
    return "queued";
  });
  active.abort(new GatewayError("auth_cancelled", "Test cancellation."));
  await rejected;
  await nextTurn();
  assert.deepEqual(starts, ["first"]);
  await assert.rejects(lane.run(new AbortController().signal, async () => starts.push("arrival")), gatewayCode("auth_cache_busy"));
  assert.deepEqual(starts, ["first"]);
  gate.resolve("discarded");
  assert.equal(await queued, "queued");
  assert.deepEqual(starts, ["first", "queued"]);
  assert.equal(await lane.run(new AbortController().signal, async () => "recovered"), "recovered");
});

test("MsalOperationLane recovers from a late SDK rejection after cancellation", async () => {
  const lane = new MsalOperationLane();
  const gate = deferred();
  const signal = new AbortController();
  const pending = lane.run(signal.signal, () => gate.promise);
  const rejected = assert.rejects(pending, gatewayCode("auth_timeout"));
  const reason = new GatewayError("auth_timeout", "Test deadline expired.");
  signal.abort(reason);
  await rejected;
  await assert.rejects(lane.run(new AbortController().signal, async () => "early"), gatewayCode("auth_cache_busy"));
  gate.reject(new Error("Late SDK rejection"));
  await nextTurn();
  assert.equal(await lane.run(new AbortController().signal, async () => "recovered"), "recovered");
});

test("MsalOperationLane never starts an already cancelled operation and preserves typed reasons", async () => {
  const lane = new MsalOperationLane();
  const signal = new AbortController();
  const reason = new GatewayError("auth_timeout", "Test deadline expired.");
  let calls = 0;
  signal.abort(reason);
  await assert.rejects(lane.run(signal.signal, async () => { calls += 1; }), (error) => error === reason);
  assert.equal(calls, 0);
  assert.equal(await lane.run(new AbortController().signal, async () => "ready"), "ready");
});
