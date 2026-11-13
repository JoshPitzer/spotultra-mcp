import assert from "node:assert/strict";
import test from "node:test";
import { GatewayError } from "@spotultra/gateway-core";
import { bounded } from "../dist/deadline.js";
import { MsalOperationLane } from "../dist/operations.js";
import { deferred, gatewayCode, nextTurn, timeouts } from "./fixtures/authentication.mjs";

const fixtureTimeoutMs = timeouts.deadline_timeout_ms;

test("bounded returns completed work and removes the caller cancellation listener", async () => {
  const caller = new AbortController();
  let deadline;
  const result = await bounded(async (assertActive, signal) => {
    deadline = signal;
    assertActive();
    return "completed";
  }, fixtureTimeoutMs, caller.signal);
  assert.equal(result, "completed");
  caller.abort();
  assert.equal(deadline.aborted, false);
});

test("bounded deadline rejects promptly and aborts its operation scope", { timeout: timeouts.token_timeout_ms }, async () => {
  const pending = deferred();
  const entered = deferred();
  let deadline;
  let checkActive;
  const result = bounded(async (assertActive, signal) => {
    checkActive = assertActive;
    deadline = signal;
    entered.resolve();
    return pending.promise;
  }, fixtureTimeoutMs);
  const failure = assert.rejects(result, gatewayCode("auth_timeout"));
  await entered.promise;
  await failure;
  assert.equal(deadline.aborted, true);
  assert.ok(deadline.reason instanceof GatewayError);
  assert.equal(deadline.reason.code, "auth_timeout");
  assert.throws(checkActive, (error) => error === deadline.reason);
  pending.resolve("late value");
  await pending.promise;
  await assert.rejects(result, (error) => error === deadline.reason);
});

test("bounded preserves typed caller cancellation and guards late completion", async () => {
  const caller = new AbortController();
  const entered = deferred();
  const pending = deferred();
  let deadline;
  let checkActive;
  const result = bounded(async (assertActive, signal) => {
    checkActive = assertActive;
    deadline = signal;
    entered.resolve();
    return pending.promise;
  }, timeouts.token_timeout_ms, caller.signal);
  const reason = new GatewayError("auth_selection_changed", "Synthetic selection change.");
  const failure = assert.rejects(result, (error) => error === reason);
  await entered.promise;
  caller.abort(reason);
  await failure;
  assert.equal(deadline.aborted, true);
  assert.equal(deadline.reason, reason);
  assert.throws(checkActive, (error) => error === reason);
  pending.resolve("late completion");
  await pending.promise;
  await assert.rejects(result, (error) => error === reason);
});

test("bounded converts ordinary caller cancellation into auth_cancelled", async () => {
  const caller = new AbortController();
  const entered = deferred();
  const pending = deferred();
  const result = bounded(async () => {
    entered.resolve();
    return pending.promise;
  }, timeouts.token_timeout_ms, caller.signal);
  const failure = assert.rejects(result, gatewayCode("auth_cancelled"));
  await entered.promise;
  caller.abort(new Error("synthetic ordinary reason"));
  await failure;
  pending.resolve();
});

test("an already cancelled caller never starts bounded work", async () => {
  const caller = new AbortController();
  caller.abort();
  await assert.rejects(bounded(async () => assert.fail("cancelled work must not start"), fixtureTimeoutMs, caller.signal), gatewayCode("auth_cancelled"));
});

test("a bounded deadline includes queue waiting and removes expired work", { timeout: timeouts.token_timeout_ms }, async () => {
  const lane = new MsalOperationLane();
  const active = deferred();
  const running = lane.run(new AbortController().signal, () => active.promise);
  let queuedRuns = 0;
  const waiting = bounded((assertActive, signal) => lane.run(signal, async () => {
    assertActive();
    queuedRuns += 1;
    return "expired";
  }), fixtureTimeoutMs);
  await assert.rejects(waiting, gatewayCode("auth_timeout"));
  assert.equal(queuedRuns, 0);
  active.resolve("first");
  assert.equal(await running, "first");
  assert.equal(await lane.run(new AbortController().signal, async () => "recovered"), "recovered");
  assert.equal(queuedRuns, 0);
});

test("bounded active cancellation leaves the lane held until the operation settles", { timeout: timeouts.token_timeout_ms }, async () => {
  const lane = new MsalOperationLane();
  const active = deferred();
  const entered = deferred();
  const result = bounded((assertActive, signal) => lane.run(signal, async () => {
    assertActive();
    entered.resolve();
    return active.promise;
  }), fixtureTimeoutMs);
  const failure = assert.rejects(result, gatewayCode("auth_timeout"));
  await entered.promise;
  await failure;
  await assert.rejects(lane.run(new AbortController().signal, async () => assert.fail("busy lane must not start work")), gatewayCode("auth_cache_busy"));
  active.resolve("late operation");
  await active.promise;
  await nextTurn();
  assert.equal(await lane.run(new AbortController().signal, async () => "available"), "available");
});
