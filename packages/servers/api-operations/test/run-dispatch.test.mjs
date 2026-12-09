import assert from "node:assert/strict";
import test from "node:test";
import { RunDispatch } from "../dist/src/runs/execution-dispatch.js";

function resumedRun(resume, { onFailure, settle } = {}) {
  const events = [];
  const goals = ["g1", "g2"].map((key) => ({ key, operation: key, role: "goal", effect: "write" }));
  const items = [0, 1].map((index) => ({ index, name: String(index), steps: new Map(goals.map((goal) => [goal.key, { outcome: "in_progress", continuation: { composed: { item: index, step: goal.key } } }])) }));
  const run = { id: "run", plan: { steps: goals, inputs: [], proposed: [] }, projection: {}, items, confirmed: new Map(), notes: [], on_failure: onFailure };
  const dispatch = new RunDispatch({
    invoker: {
      resume: async (continuation) => { events.push(["resume", continuation.composed.item, continuation.composed.step]); return resume(continuation); },
      release: (composed) => events.push(["release", composed.item, composed.step]),
    },
    disk: { progress: async (_id, line) => {
      events.push(["settle", line.item, line.step, line.result.outcome]);
      assert.equal(items[line.item].steps.get(line.step).outcome, line.result.outcome);
      assert.equal("continuation" in line.result, false);
      await settle?.(line);
    } },
  }, run, {
    flight: (item, step) => events.push(["flight", item.index, step]),
    clearFlight: () => events.push(["clear"]),
    item: (item) => item,
  }, {
    status: (status) => events.push(["status", status]),
    stop: (stop) => events.push(["stop", stop.reason]),
  }, {}, new AbortController().signal, () => 0, async () => {}, {}, {}, {}, {}, {}, {
    written: async () => events.push(["written"]),
    handleTokens: () => {},
  }, {});
  return { events, items, walk: () => dispatch.walkRange(goals, items) };
}

test("resumed goals keep item and goal order, clear flight, and settle before releasing", async () => {
  const { events, walk } = resumedRun(() => ({ status: "completed", sent: true }));
  assert.equal(await walk(), false);
  assert.deepEqual(events, [0, 1].flatMap((item) => ["g1", "g2"].flatMap((step) => [
    ["flight", item, step], ["resume", item, step], ["clear"], ["written"], ["settle", item, step, "completed"], ["release", item, step],
  ])));
});

test("a failed resumed goal can break the goal loop and continue with the next item", async () => {
  const { events, items, walk } = resumedRun(() => ({ status: "failed", sent: true }), { onFailure: "skip" });
  assert.equal(await walk(), false);
  assert.deepEqual(events.filter(([event]) => event === "resume"), [["resume", 0, "g1"], ["resume", 1, "g1"]]);
  assert.equal(items[0].steps.get("g2").outcome, "in_progress");
  assert.equal(events.some(([event]) => event === "status"), false);
});

test("a failed resumed goal without skipping returns from traversal", async () => {
  const { events, walk } = resumedRun(() => ({ status: "failed", sent: true }));
  assert.equal(await walk(), undefined);
  assert.deepEqual(events.filter(([event]) => event === "resume"), [["resume", 0, "g1"]]);
  assert.ok(events.some(([event, status]) => event === "status" && status === "failed"));
});

test("an accepted resumed write ends its record while allowing the next item", async () => {
  const { events, walk } = resumedRun(() => ({ status: "accepted", sent: true }));
  assert.equal(await walk(), false);
  assert.deepEqual(events.filter(([event]) => event === "resume"), [["resume", 0, "g1"], ["resume", 1, "g1"]]);
  assert.equal(events.some(([event]) => event === "status"), false);
});

test("a pending resumed invocation settles and pauses while retaining its request", async () => {
  const { events, items, walk } = resumedRun((continuation) => ({ status: "in_progress", sent: true, continuation }));
  assert.equal(await walk(), undefined);
  assert.equal(items[0].steps.get("g1").outcome, "in_progress");
  assert.deepEqual(events, [["flight", 0, "g1"], ["resume", 0, "g1"], ["clear"], ["written"], ["settle", 0, "g1", "in_progress"], ["status", "paused"], ["stop", "in_progress"]]);
});

test("a resume error clears flight without settling or releasing the request", async () => {
  const error = new Error("resume failed");
  const { events, walk } = resumedRun(() => { throw error; });
  await assert.rejects(walk(), (caught) => caught === error);
  assert.deepEqual(events, [["flight", 0, "g1"], ["resume", 0, "g1"], ["clear"]]);
});

test("a sign-in pause clears flight and preserves the original continuation without settlement", async () => {
  const { events, items, walk } = resumedRun(() => ({ status: "refused", sent: false, error: { code: "delegated_identity_unavailable" } }));
  const current = items[0].steps.get("g1");
  await assert.rejects(walk(), { reason: "delegated_identity_unavailable" });
  assert.equal(items[0].steps.get("g1"), current);
  assert.deepEqual(events, [["flight", 0, "g1"], ["resume", 0, "g1"], ["clear"]]);
});

test("failed settlement leaves the completed invocation recorded and does not release its request", async () => {
  const error = new Error("disk failed");
  const { events, items, walk } = resumedRun(() => ({ status: "completed", sent: true }), { settle: () => { throw error; } });
  await assert.rejects(walk(), (caught) => caught === error);
  assert.equal(items[0].steps.get("g1").outcome, "completed");
  assert.equal(events.some(([event]) => event === "release"), false);
  assert.equal(events.at(-1)[0], "settle");
});
