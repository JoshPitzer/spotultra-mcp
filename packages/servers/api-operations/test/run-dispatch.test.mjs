import assert from "node:assert/strict";
import test from "node:test";
import { itemReference } from "../dist/src/planning/execution-contract.js";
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
    acceptedReads: { readOnPath: () => undefined, readOfRecord: () => undefined, readAt: () => undefined },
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

function freshRun(effect, invoke, { onFailure, approved = true, sent = false, beforeLookup, beforeSlots } = {}) {
  const events = [];
  const goals = ["g1", "g2"].map((key) => ({ key, operation: key, role: "goal", effect }));
  const items = [0, 1].map((index) => ({ index, name: String(index), steps: new Map() }));
  const stage = { phase: "send", approved: new Map() };
  const composed = { sha256: "request", review_sha256: "review" };
  const run = { id: "run", plan: { steps: goals, inputs: [], proposed: [] }, projection: {}, items, confirmed: new Map(), notes: [], on_failure: onFailure, sent };
  for (const item of items) for (const goal of goals) {
    if (approved) stage.approved.set(itemReference(goal.key, item.index), { ...composed, step: goal.key, item: item.index });
  }
  const dispatch = new RunDispatch({
    invoker: {
      uncertain: () => false,
      send: async () => { events.push(["send"]); return invoke(); },
      release: () => events.push(["release"]),
    },
    disk: { progress: async (_id, line) => events.push(["journal", line.event, line.result?.outcome]) },
  }, run, {
    flight: (item, step) => events.push(["flight", item.index, step]),
    clearFlight: () => events.push(["clear"]),
    item: (item) => item,
    sent: (value) => { events.push(["sent", value]); run.sent = value; },
  }, {
    status: (status) => events.push(["status", status]),
    stop: (stop) => events.push(["stop", stop.reason]),
  }, {}, new AbortController().signal, () => 0, async (wait) => { events.push(["sleep", wait]); }, {
    slots: async () => { await beforeSlots?.(); return []; }, lists: () => [],
  }, {
    memberValues: () => [], verifyReusedScopes: () => {}, takenRecords: () => {},
    rehearse: async () => {}, unlistedTarget: () => events.push(["target"]), targetOrigin: () => { events.push(["origin"]); },
  }, {}, { lookedUp: async (goal, item) => { await beforeLookup?.(goal, item); return true; } }, {
    compose: async () => { events.push(["compose"]); return composed; },
    read: async () => { events.push(["read"]); return invoke(); },
  }, {
    written: async () => events.push(["written"]), handleTokens: () => {},
  }, {
    dropApproved: (_stage, key) => { events.push(["drop"]); stage.approved.delete(key); },
    restoreApproved: (_stage, key, value) => { events.push(["restore"]); stage.approved.set(key, value); },
    forgetConfirmed: () => events.push(["forget"]),
    changedReview: () => new Error("changed review"),
    requestTargetProof: () => { events.push(["proof"]); },
  });
  return { events, items, run, stage, dispatch, walk: () => dispatch.walkRange(goals, items, undefined, effect === "write" ? stage : undefined) };
}

for (const effect of ["read", "write"]) {
  test(`fresh ${effect} steps settle and continue in item and goal order`, async () => {
    const { events, items, walk } = freshRun(effect, () => ({ status: "completed", sent: true }));
    assert.equal(await walk(), false);
    assert.deepEqual(events.filter(([event]) => event === "flight"), [0, 1].flatMap((item) => ["g1", "g2"].map((step) => ["flight", item, step])));
    assert.ok(items.every((item) => [...item.steps.values()].every((result) => result.outcome === "completed")));
    if (effect === "write") assert.deepEqual(events.slice(0, 12), [
      ["compose"], ["drop"], ["sent", true], ["written"], ["journal", "sending", undefined],
      ["flight", 0, "g1"], ["send"], ["clear"], ["sent", true], ["forget"], ["release"], ["written"],
    ]);
    else assert.deepEqual(events.slice(0, 5), [["flight", 0, "g1"], ["read"], ["clear"], ["written"], ["journal", "settled", "completed"]]);
  });

  for (const onFailure of [undefined, "skip"]) {
    test(`fresh failed ${effect} steps ${onFailure ? "break only the current item" : "return from traversal"}`, async () => {
      const { events, walk } = freshRun(effect, () => ({ status: "failed", sent: true }), { onFailure });
      assert.equal(await walk(), onFailure ? false : undefined);
      assert.deepEqual(events.filter(([event]) => event === "flight"), onFailure ? [["flight", 0, "g1"], ["flight", 1, "g1"]] : [["flight", 0, "g1"]]);
      assert.equal(events.some(([event]) => event === "status"), !onFailure);
    });
  }
}

test("a reviewed write restores approval and prior send count before a sign-in pause", async () => {
  for (const sent of [false, true]) {
    const { events, items, run, stage, walk } = freshRun("write", () => ({ status: "refused", sent: false, error: { code: "delegated_identity_unavailable" } }), { sent });
    const approvals = [...stage.approved];
    await assert.rejects(walk(), { reason: "delegated_identity_unavailable" });
    assert.deepEqual([...stage.approved].sort(), approvals.sort());
    assert.equal(run.sent, sent);
    assert.equal(items[0].steps.size, 0);
    assert.deepEqual(events.slice(-3), [["restore"], ["sent", sent], ["journal", "settled", "not_sent"]]);
    assert.equal(events.some(([event]) => event === "release" || event === "forget"), false);
  }
});

test("an unapproved write stalls without invoking the send protocol", async () => {
  const { events, walk } = freshRun("write", () => { throw new Error("must not send"); }, { approved: false });
  assert.equal(await walk(), true);
  assert.deepEqual(events, []);
});

test("a read waiting on confirmation stalls without invoking its transport", async () => {
  const fixture = freshRun("read", () => { throw new Error("must not read"); });
  for (const item of fixture.items) item.steps.set("g1", { outcome: "awaiting_confirmation" });
  const stage = { phase: "review", approved: new Map(fixture.items.map((item) => [itemReference("g1", item.index), {}])) };
  const goals = ["g1", "g2"].map((key) => ({ key, operation: key, role: "goal", effect: "read" }));
  assert.equal(await fixture.dispatch.walkRange(goals, fixture.items, undefined, stage), true);
  assert.deepEqual(fixture.events, []);
});


test("the dispatch write timing API restores a deadline and exposes subsequent retry delays", async () => {
  const { dispatch, events, walk } = freshRun("write", () => ({ status: "completed", sent: true, retry_after_ms: 25 }));
  assert.equal(dispatch.nextWriteAt, 0);
  dispatch.nextWriteAt = 10;
  assert.equal(dispatch.nextWriteAt, 10);
  assert.equal(await walk(), false);
  assert.deepEqual(events.filter(([event]) => event === "sleep"), [["sleep", 10], ["sleep", 25], ["sleep", 25], ["sleep", 25]]);
  assert.equal(dispatch.nextWriteAt, 25);
});


for (const boundary of ["beforeLookup", "beforeSlots"]) {
  for (const awaiting of [false, true]) {
    test(`write review uses the original current result when the step map changes during ${boundary} (awaiting=${awaiting})`, async () => {
      let fixture;
      fixture = freshRun("write", () => { throw new Error("must not send"); }, {
        approved: false,
        [boundary]: () => {
          for (const item of fixture.items) {
            if (awaiting) item.steps.delete("g1");
            else item.steps.set("g1", { outcome: "awaiting_confirmation" });
          }
        },
      });
      if (awaiting) for (const item of fixture.items) item.steps.set("g1", { outcome: "awaiting_confirmation" });
      const walk = () => fixture.dispatch.walkRange(fixture.run.plan.steps, fixture.items.slice(0, 1), undefined, fixture.stage);
      if (awaiting) await assert.rejects(walk(), { message: "changed review" });
      else assert.equal(await walk(), true);
      assert.deepEqual(fixture.events, []);
    });
  }

  for (const records of [false, true]) {
    test(`write target checks use the traversal's original record mode during ${boundary} (records=${records})`, async () => {
      let fixture;
      fixture = freshRun("write", () => ({ status: "completed", sent: true }), {
        [boundary]: () => { fixture.run.recordRun = records ? undefined : fixture.stage; },
      });
      if (records) fixture.run.recordRun = fixture.stage;
      assert.equal(await fixture.walk(), false);
      for (const event of ["target", "origin", "proof"]) {
        assert.equal(fixture.events.filter(([name]) => name === event).length, records ? 4 : 0);
      }
    });
  }
}
