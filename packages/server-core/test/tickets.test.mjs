import assert from "node:assert/strict";
import test from "node:test";
import { createTicketStore } from "../dist/src/execution/tickets.js";

test("consumption, eviction and close each cancel the corresponding ticket timer", (t) => {
  const timers = new Set();
  t.mock.method(globalThis, "setTimeout", () => {
    const timer = { unref() { return this; } };
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", (timer) => assert.ok(timers.delete(timer)));
  const disposed = [];
  const store = createTicketStore({ ttl_ms: 1000, max_entries: 1, dispose: (value) => disposed.push(value) });
  const owner = { tenant_id: "tenant", account_id: "account" };
  const first = store.issue("first", owner);
  assert.equal(store.consume(first, owner), "first");
  assert.equal(timers.size, 0);
  store.issue("second", owner);
  store.issue("third", owner);
  assert.equal(timers.size, 1);
  assert.deepEqual(disposed, ["second"]);
  store.close();
  assert.equal(timers.size, 0);
  assert.deepEqual(disposed, ["second", "third"]);
});

test("ticket disposal waits for all file releases and preserves a service result when cleanup fails", async () => {
  const { createTicketDisposal } = await import("../dist/src/execution/state.js");
  const pending = Promise.withResolvers();
  const started = [];
  const dispose = createTicketDisposal({ async release(location) {
    started.push(location);
    if (location === "later") await pending.promise;
    throw new Error("fixture cleanup unavailable");
  } });
  const bytes = Uint8Array.of(1);
  const ticket = { request: { body: { parts: [bytes, { spooled: true, location: "one" }, { spooled: true, location: "later" }] } } };
  async function send() {
    try { return "accepted"; } finally { await dispose.release(ticket); }
  }
  const outcome = send();
  let closed = false;
  const closing = dispose.drain().then(() => { closed = true; });
  await Promise.resolve();
  assert.deepEqual(started, ["one", "later"]);
  assert.equal(closed, false);
  pending.resolve();
  assert.equal(await outcome, "accepted");
  await closing;
  assert.deepEqual(bytes, Uint8Array.of(0));
});
