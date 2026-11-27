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
