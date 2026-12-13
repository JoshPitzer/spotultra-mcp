import assert from "node:assert/strict";
import test from "node:test";
import { completed, listHandlers } from "./fixtures/chains.mjs";
import { setup, goal, writes } from "./support/run-scenarios.mjs";
import { writeRows } from "./support/runs.mjs";

const stages = { "fabric/46": () => completed({ value: [{ id: 0, displayName: "Dev stage" }] }) };

const devStage = { "g1/path_parameters:stageId": { match: { displayName: "Dev stage" } } };

test("a long-running read pauses, keeps its request and continue follows it without sending it again", async () => {
  const { invoker, start, call } = setup({
    ...stages,
    "fabric/45": (_values, _count, entry) => ({ status: "in_progress", sent: true, http_status: 202, continuation: { composed: entry, status: 202, operation_id: "op-1" } }),
    resume: () => completed({ ok: true }, { result: { response: { ok: true } } }),
  });
  const paused = await start(goal(["fabric/45"]), devStage);
  assert.equal(paused.status, "paused");
  assert.equal(paused.error.code, "in_progress");
  assert.equal(invoker.released.includes("fabric/45"), false);
  const done = await call({ run_id: paused.run_id, continue: true });
  assert.equal(done.status, "completed");
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/45" && !entry.resumed).length, 1);
  assert.equal(invoker.sent.filter((entry) => entry.resumed).length, 1);
  assert.equal(invoker.released.includes("fabric/45"), true);
});

test("a read left in progress with nothing to follow is read again on continue", async () => {
  const { invoker, start, call } = setup({
    ...stages,
    "fabric/45": (_values, count) => count === 1 ? { status: "in_progress", sent: true, http_status: 202 } : completed({ ok: true }, { result: { response: { ok: true } } }),
  });
  const paused = await start(goal(["fabric/45"]), devStage);
  assert.equal(paused.status, "paused");
  const done = await call({ run_id: paused.run_id, continue: true });
  assert.equal(done.status, "completed");
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/45").length, 2);
});

test("a write left in progress with nothing to follow stops and is never sent again", async () => {
  const { invoker, start, call } = setup({ "fabric/20": () => ({ status: "in_progress", sent: true, http_status: 202 }) });
  const pending = await start(goal(["fabric/20"]), { "g1/body:displayName": { value: "Lab" } });
  const stopped = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(stopped.status, "stopped");
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  assert.equal(writes(invoker, "fabric/20").length, 1);
});

test("a whole object one step returns is carried into the next step's request body", async () => {
  const definition = { format: "TMDL", parts: [{ path: "model.tmdl", payload: "eA==", payloadType: "InlineBase64" }, { path: ".platform", payload: "eQ==", payloadType: "InlineBase64" }] };
  const { invoker, start, call } = setup({ "fabric/60": () => completed({ definition }), "fabric/61": () => completed({ id: "thing-new" }) });
  const pending = await start(goal(["fabric/60", "fabric/61"]), { "g2/body:displayName": { value: "Lab" } });
  assert.equal(pending.status, "needs_confirmation");
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/61")[0].values, { "body:displayName": "Lab", "body:definition.format": "TMDL", "body:definition.parts": definition.parts });
});

test("a long-running write pauses and continue follows it without resending", async () => {
  const continuation = { composed: { plane: "fabric", id: "20" }, status: 202, operation_id: "op-1" };
  const { invoker, start, call } = setup({ "fabric/20": () => ({ status: "in_progress", sent: true, http_status: 202, continuation }), resume: () => completed({ id: "ws-new" }) });
  const pending = await start(goal(["fabric/20"]), { "g1/body:displayName": { value: "Lab" } });
  const paused = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(paused.status, "paused");
  const done = await call({ run_id: pending.run_id, continue: true });
  assert.equal(done.status, "completed");
  assert.equal(writes(invoker, "fabric/20").filter((entry) => !entry.resumed).length, 1);
  assert.equal(invoker.sent.filter((entry) => entry.resumed).length, 1);
});

test("an accepted job is followed through the state the corpus states, and an undescribed state stops the run", async () => {
  const states = ["Running", "Succeeded"];
  const tracked = setup({ "power-bi/30": () => ({ status: "accepted", sent: true, http_status: 202, body: { id: "scan-1" } }), "power-bi/31": () => completed({ status: states.shift() }) });
  const pending = await tracked.start(goal(["power-bi/30", "power-bi/31"]), { "g1/body:label": { value: "nightly" } });
  const done = await tracked.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(tracked.invoker.sent.filter((entry) => entry.id === "power-bi/31").map((entry) => entry.values["path:scanId"]), ["scan-1", "scan-1"]);
  const odd = setup({ "power-bi/30": () => ({ status: "accepted", sent: true, http_status: 202, body: { id: "scan-2" } }), "power-bi/31": () => completed({ status: "Weird" }) });
  const second = await odd.start(goal(["power-bi/30", "power-bi/31"]), { "g1/body:label": { value: "nightly" } });
  const stopped = await odd.call({ run_id: second.run_id, confirm: second.confirmation.digest });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.error.code, "state_undetermined");
  assert.match(stopped.error.message, /"Weird".*cannot be determined/u);
});

test("a job tracked by a separate state read is polled on the producer's own resources before its result is read", async () => {
  const states = ["Running", "Succeeded"];
  const { invoker, start, call } = setup(listHandlers({
    "power-bi/32": () => ({ status: "accepted", sent: true, http_status: 202, body: { id: "exp-1" } }),
    "power-bi/33": () => completed({ status: states.shift() }),
    "power-bi/34": () => completed({ file: "bytes" }),
  }));
  const pending = await start(goal(["power-bi/32", "power-bi/34"]), {
    "g2/path_parameters:groupId": { match: { name: "ABC" } },
    "g2/path_parameters:reportId": { match: { name: "Sales" } },
  });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(writeRows(pending).map((entry) => entry.operation), ["power-bi/32"]);
  assert.equal(writeRows(pending)[0].body["path:reportId"], "r-1");
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done));
  const polls = invoker.sent.filter((entry) => entry.id === "power-bi/33");
  assert.equal(polls.length, 2);
  assert.deepEqual(polls[0].values, { "path:groupId": "g-abc", "path:reportId": "r-1", "path:exportId": "exp-1" });
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/34").map((entry) => entry.values["path:exportId"]), ["exp-1"]);
});

test("a handed-over identity is used on the producer's own workspace in the dependent write", async () => {
  const { start, call } = setup(listHandlers({ "fabric/23": () => completed({ id: "it-new" }), "fabric/24": () => completed(null) }));
  const first = await start(goal(["fabric/23", "fabric/24"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g1/body:displayName": { value: "Lab" } });
  const second = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(second.status, "needs_confirmation");
  assert.deepEqual(writeRows(second).map((entry) => [entry.operation, entry.body]), [["fabric/24", { "path:workspaceId": "ws-abc", "path:itemId": "it-new" }]]);
});

test("an accepted producer run on its own ends completed with the write stated as accepted, names where its result is fetched and hands back a token for it", async () => {
  const { start, call } = setup(listHandlers({ "power-bi/32": () => ({ status: "accepted", sent: true, http_status: 202, body: { id: "exp-9" } }) }));
  const pending = await start(goal(["power-bi/32"]), { "g1/path_parameters:groupId": { match: { name: "ABC" } }, "g1/path_parameters:reportId": { match: { name: "Sales" } } });
  const stopped = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(stopped.status, "completed");
  assert.equal(stopped.error, undefined);
  assert.equal(stopped.outcome.outcomes.g1, "accepted");
  assert.match(stopped.outcome.notes[0], /cannot see when it finishes/u);
  assert.deepEqual(stopped.follow_ups, { columns: ["step", "operation"], rows: [["g1", "power-bi/34"]] });
  assert.ok(typeof stopped.outcome.handle_tokens["power-bi/34/path_parameters:exportId"] === "string");
});
