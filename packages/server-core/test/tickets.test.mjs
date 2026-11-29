import assert from "node:assert/strict";
import test from "node:test";
import { createSavedResultStore } from "../dist/src/storage/results.js";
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

test("a store without a lifetime needs no clock or timers and still enforces ownership and capacity", (t) => {
  const unexpected = () => assert.fail("a store without expiry must not schedule or check expiry");
  t.mock.method(globalThis, "setTimeout", unexpected);
  const store = createTicketStore({ ttl_ms: undefined, max_entries: 1, now: unexpected });
  const owner = { tenant_id: "tenant", account_id: "account" };
  const first = store.issue("first", owner);
  assert.equal(store.read(first, { ...owner, tenant_id: "elsewhere" }), undefined);
  assert.equal(store.read(first, { ...owner, account_id: "another user" }), undefined);
  assert.equal(store.read(first, owner), "first");
  const second = store.issue("second", owner);
  assert.equal(store.read(first, owner), undefined);
  assert.equal(store.read(second, owner), "second");
  store.close();
  assert.equal(store.read(second, owner), undefined);
});

test("an explicitly timed store still expires a ticket at its deadline", () => {
  let now = 0;
  const store = createTicketStore({ ttl_ms: 1000, max_entries: 1, now: () => now });
  const owner = { tenant_id: "tenant", account_id: "account" };
  const token = store.issue("value", owner);
  now = 999;
  assert.equal(store.read(token, owner), "value");
  now = 1000;
  assert.equal(store.read(token, owner), undefined);
  store.close();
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

test("saved result references isolate owners and executors and close with the server", () => {
  const store = createSavedResultStore({});
  const other = createSavedResultStore({});
  const owner = { account_id: "reader", tenant_id: "tenant" };
  const ticket = { provider: "fabric", id: "365", source_digest: "digest", status: 200, paged: false, headers: {}, files: [] };
  try {
    const handle = store.issue(ticket, owner);
    assert.deepEqual(store.read(handle, owner), ticket);
    assert.equal(other.read(handle, owner), undefined);
    assert.equal(store.read(handle, { ...owner, tenant_id: "another tenant" }), undefined);
    assert.equal(store.read(handle, { ...owner, account_id: "another account" }), undefined);
    assert.equal(store.read("invalid", owner), undefined);
    store.close();
    assert.equal(store.read(handle, owner), undefined);
    assert.throws(() => store.issue(ticket, owner), /ticket_store_closed/);
  } finally {
    store.close();
    other.close();
  }
});

test("an explicit result capacity or lifetime applies independently", () => {
  let now = 0;
  const owner = { account_id: "reader", tenant_id: "tenant" };
  const timed = createSavedResultStore({ result_ttl_ms: 2000 }, () => now);
  const bounded = createSavedResultStore({ max_results: 1 });
  try {
    const handles = Array.from({ length: 300 }, (_, index) => timed.issue(index, owner));
    assert.equal(timed.read(handles[0], owner), 0);
    now = 2000;
    assert.equal(timed.read(handles[0], owner), undefined);
    const old = bounded.issue("first", owner);
    const latest = bounded.issue("second", owner);
    assert.equal(bounded.read(old, owner), undefined);
    assert.equal(bounded.read(latest, owner), "second");
  } finally {
    timed.close();
    bounded.close();
  }
});
