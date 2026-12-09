import assert from "node:assert/strict";
import test from "node:test";
import { runsConfig } from "../dist/src/runs/config.js";
import { expiresAt, runLifetime } from "../dist/src/runs/lifetime.js";
import { removeExpired } from "../dist/src/runs/retention.js";
import { expiresAt as publicExpiresAt, removeExpired as publicRemoveExpired } from "../dist/src/runs/index.js";

test("lifetime policy preserves terminal statuses, timestamps, defaults and infinity", () => {
  assert.equal(publicExpiresAt, expiresAt);
  assert.equal(publicRemoveExpired, removeExpired);
  for (const status of Object.values(runsConfig.codes.statuses)) {
    const ended = ["completed", "failed", "stopped"].includes(status);
    assert.equal(runLifetime(status), ended ? runsConfig.limits.finished_run_ttl_ms : Infinity);
    assert.equal(expiresAt({ status, written_at: 10, stopped_at: 0 }, 20), ended ? 20 : Infinity);
    assert.equal(expiresAt({ status, written_at: 10 }, 20), ended ? 30 : Infinity);
    assert.equal(expiresAt({ status, written_at: 10 }, Infinity), Infinity);
  }
  assert.equal(runLifetime("unrecognized", 0), Infinity);
});

test("retention uses the storage contract, awaits removals in enumeration order and stably sorts kept records", async () => {
  const records = [
    { run_id: "expired-first", status: "completed", stopped_at: 0, written_at: 200 },
    { run_id: "late", status: "completed", stopped_at: 20, written_at: 200 },
    { run_id: "equal-boundary", status: "failed", written_at: 10 },
    { run_id: "early", status: "needs_confirmation", written_at: 5 },
    { run_id: "tie", status: "running", stopped_at: 20, written_at: 200 },
  ];
  const gate = Promise.withResolvers();
  const events = [];
  const pending = removeExpired({
    finishedTtlMs: 20,
    records: async () => records,
    remove: async (id, now) => {
      events.push([id, now]);
      if (id === "expired-first") await gate.promise;
    },
  }, 30);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, [["expired-first", 30]]);
  gate.resolve();
  const kept = await pending;
  assert.deepEqual(events, [["expired-first", 30], ["equal-boundary", 30]]);
  assert.deepEqual(kept, [records[3], records[1], records[4]]);
  assert.equal(kept[0], records[3]);
  assert.equal(records[0].run_id, "expired-first");
});

test("retention propagates enumeration and removal errors without continuing the sweep", async () => {
  const failure = new Error("storage failed");
  await assert.rejects(removeExpired({ records: async () => { throw failure; } }, 30), (error) => error === failure);
  const events = [];
  await assert.rejects(removeExpired({
    finishedTtlMs: 0,
    records: async () => ["first", "second"].map((run_id) => ({ run_id, status: "completed", written_at: 0 })),
    remove: async (id) => { events.push(id); throw failure; },
  }, 30), (error) => error === failure);
  assert.deepEqual(events, ["first"]);
});
