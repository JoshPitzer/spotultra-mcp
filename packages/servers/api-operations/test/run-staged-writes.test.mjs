import assert from "node:assert/strict";
import test from "node:test";
import { createRunDisk } from "../dist/src/runs/index.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { completed, items, listHandlers, planningCorpus, stages as pipelineStages } from "./fixtures/chains.mjs";
import { setup, recordPages, goal, writes } from "./support/run-scenarios.mjs";

const largeSet = 256;

const abc = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

const move = {
  ...abc,
  "g1/body:items": { set: { where: { type: "report" } } },
  "g1/body:targetFolderId": { match: { displayName: "Archive" } },
};

const archive = {
  "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } },
  "g1/body:displayName": { value: "Archive" },
};

const archiveAll = { ...archive, "g2/body:items": { set: { where: { type: "report" } } } };

const archiveEach = { ...archive, "g2/path_parameters:itemId": { set: { where: { type: "report" } } } };

const release = {
  "g1/body:displayName": { value: "Release" },
  "g2/body:workspaceId": { match: { displayName: "ABC" } },
  "g2/path_parameters:stageId": { match: { displayName: "Test" } },
};

const refusedWrite = { status: "failed", sent: true, http_status: 403, error: { code: "api_error_response", error_code: "InsufficientPrivileges", error_message: "Not allowed." } };

function archiveHandlers(overrides = {}) {
  return listHandlers({ "fabric/6": () => completed({ id: "f-new", displayName: "Archive" }), "fabric/3": () => completed(null), "fabric/7": () => completed(null), ...overrides });
}

function pipelineHandlers(overrides = {}) {
  return listHandlers({ "fabric/8": () => completed({ id: "p-new", displayName: "Release" }), "fabric/9": () => completed({ value: pipelineStages }), "fabric/10": () => completed(null), ...overrides });
}

test("a goal that runs once before a set is confirmed first, sent once, and fills every request of the set in a second confirmation that names the targets", async () => {
  const { invoker, start, call } = setup(archiveHandlers());
  const first = await start(goal(["fabric/6", "fabric/3"]), archiveAll);
  assert.equal(first.status, "needs_confirmation");
  assert.deepEqual(first.confirmation.writes.map((entry) => [entry.step, entry.requests]), [["g1", 1]]);
  assert.equal(first.confirmation.writes[0].shown[0].item, undefined);
  assert.equal(first.confirmation.set.count, 3);
  assert.deepEqual(first.confirmation.set.targets.map((target) => target.name), ["Sales", "Costs", "Margins"]);
  assert.equal(first.confirmation.set.confirmed_later, "This confirmation covers only the step that runs once. The writes for the 3 records of the set are not part of it and nothing is sent to those records yet: they are shown and confirmed separately once this step is done.");
  assert.deepEqual(first.confirmation.targets.map((target) => [target.for, target.name, target.id]), [["g1/path_parameters:workspaceId", "ABC", "ws-abc"]]);
  assert.equal(first.confirmation.skip_failures, undefined);
  assert.equal(first.between_stages, undefined);
  assert.deepEqual(first.once.map((entry) => [entry.step, entry.name, entry.outcome]), [["g1", "Folders_Create", "awaiting_confirmation"]]);
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/6" || entry.id === "fabric/3").length, 0);
  const second = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(second.status, "needs_confirmation");
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.equal(writes(invoker, "fabric/3").length, 0);
  assert.deepEqual(second.confirmation.writes.map((entry) => [entry.step, entry.requests]), [["g2", 2]]);
  assert.deepEqual(second.confirmation.writes[0].shown.map((entry) => [entry.body["body:targetFolderId"], entry.body["body:items"], entry.body["path:workspaceId"]]), [["f-new", ["it-1", "it-2"], "ws-abc"], ["f-new", ["it-4"], "ws-abc"]]);
  assert.deepEqual(second.confirmation.filled_by_earlier_steps, [{ ref: "g2/body:targetFolderId", value: "f-new", returned_by: "g1", operation: "fabric/6", name: "Folders_Create", given: [{ ref: "g1/body:displayName", value: "Archive" }] }]);
  assert.deepEqual(second.confirmation.set.targets.map((target) => target.name), ["Sales", "Costs", "Margins"]);
  assert.equal(second.confirmation.set.confirmed_later, undefined);
  assert.ok(second.stated.some((entry) => entry.ref === "g1/body:displayName"));
  assert.ok(second.confirmation.skip_failures.digest);
  assert.match(second.between_stages, /have not been sent/u);
  assert.deepEqual(second.once, [{ step: "g1", operation: "fabric/6", name: "Folders_Create", outcome: "completed", http_status: 200, returned: [{ for: "g2/body:targetFolderId", value: "f-new" }] }]);
  assert.deepEqual(second.items.map((item) => item.outcomes), [{ g2: "awaiting_confirmation" }, { g2: "awaiting_confirmation" }]);
  await assert.rejects(call({ run_id: first.run_id, continue: true }), { code: "run_not_waiting" });
  const done = await call({ run_id: first.run_id, confirm: second.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(done.between_stages, undefined);
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.deepEqual(writes(invoker, "fabric/3").map((entry) => [entry.values["body:targetFolderId"], entry.values["body:items"]]), [["f-new", ["it-1", "it-2"]], ["f-new", ["it-4"]]]);
  assert.deepEqual(done.counts.records, { completed: 2 });
});

test("a goal that runs once and fails sends nothing of the set", async () => {
  const { invoker, start, call } = setup(archiveHandlers({ "fabric/6": () => refusedWrite }));
  const first = await start(goal(["fabric/6", "fabric/3"]), archiveAll);
  const done = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "failed");
  assert.equal(done.once[0].outcome, "failed");
  assert.equal(done.once[0].error.error_code, "InsufficientPrivileges");
  assert.equal(done.once[0].returned, undefined);
  assert.deepEqual(done.items.map((item) => item.outcomes.g2), ["not_sent", "not_sent"]);
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.equal(writes(invoker, "fabric/3").length, 0);
  await assert.rejects(call({ run_id: first.run_id, continue: true }), { code: "run_not_waiting" });
});

test("a set that repeats per record takes the one-time step's value for every record, and a failed second stage reports what the first stage created and leaves it", async () => {
  const fine = setup(archiveHandlers());
  const first = await fine.start(goal(["fabric/6", "fabric/7"]), archiveEach);
  assert.deepEqual(first.confirmation.writes.map((entry) => entry.step), ["g1"]);
  const second = await fine.call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.deepEqual(second.confirmation.writes.map((entry) => [entry.step, entry.requests]), [["g2", 3]]);
  assert.deepEqual(second.confirmation.writes[0].shown.map((entry) => [entry.item, entry.body["path:itemId"], entry.body["body:targetFolderId"]]), [["Sales", "it-1", "f-new"], ["Costs", "it-2", "f-new"], ["Margins", "it-4", "f-new"]]);
  const done = await fine.call({ run_id: first.run_id, confirm: second.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(writes(fine.invoker, "fabric/6").length, 1);
  assert.deepEqual(writes(fine.invoker, "fabric/7").map((entry) => entry.values["body:targetFolderId"]), ["f-new", "f-new", "f-new"]);
  assert.deepEqual(done.items.map((item) => item.outcomes), [{ g2: "completed" }, { g2: "completed" }, { g2: "completed" }]);

  const { invoker, start, call } = setup(archiveHandlers({ "fabric/7": (values) => values["path:itemId"] === "it-2" ? refusedWrite : completed(null) }));
  const one = await start(goal(["fabric/6", "fabric/7"]), archiveEach);
  const two = await call({ run_id: one.run_id, confirm: one.confirmation.digest });
  const stopped = await call({ run_id: one.run_id, confirm: two.confirmation.digest });
  assert.equal(stopped.status, "failed");
  assert.deepEqual(stopped.once, [{ step: "g1", operation: "fabric/6", name: "Folders_Create", outcome: "completed", http_status: 200, returned: [{ for: "g2/body:targetFolderId", value: "f-new" }] }]);
  assert.deepEqual(stopped.items.map((item) => [item.item, item.outcomes.g2]), [["Sales", "completed"], ["Costs", "failed"], ["Margins", "not_sent"]]);
  assert.deepEqual(stopped.not_completed.map((entry) => [entry.item, entry.state]), [["Costs", "failed"], ["Margins", "not_sent"]]);
  assert.deepEqual(invoker.sent.filter((entry) => entry.id !== "fabric/1" && entry.id !== "fabric/2").map((entry) => entry.id), ["fabric/6", "fabric/7", "fabric/7"]);
  await assert.rejects(call({ run_id: one.run_id, continue: true }), { code: "run_not_waiting" });
  await assert.rejects(call({ run_id: one.run_id, confirm: two.confirmation.digest }), { code: "confirmation_mismatch" });
  assert.equal(writes(invoker, "fabric/6").length, 1);
});

test("under the choice to carry on, a refused record of the second stage is passed over and the one-time step is never passed over or sent again", async () => {
  const { invoker, start, call } = setup(archiveHandlers({ "fabric/7": (values) => values["path:itemId"] === "it-2" ? refusedWrite : completed(null) }));
  const one = await start(goal(["fabric/6", "fabric/7"]), archiveEach);
  const two = await call({ run_id: one.run_id, confirm: one.confirmation.digest });
  const done = await call({ run_id: one.run_id, confirm: two.confirmation.skip_failures.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "records_failed");
  assert.deepEqual(done.items.map((item) => item.outcomes.g2), ["completed", "failed", "completed"]);
  assert.equal(writes(invoker, "fabric/6").length, 1);
  const failing = setup(archiveHandlers({ "fabric/6": () => refusedWrite }));
  const first = await failing.start(goal(["fabric/6", "fabric/7"]), archiveEach);
  assert.equal(first.confirmation.skip_failures, undefined);
  const failed = await failing.call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(failed.stop.reason, "failed");
  assert.equal(writes(failing.invoker, "fabric/7").length, 0);
});

test("a selection that needs a new resource rebuilds its review on restart without repeating the approved write", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "deferred-selection-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const disk = createRunDisk(root);
  const firstProcess = setup(pipelineHandlers(), undefined, planningCorpus(), disk);
  const { invoker, start, call } = firstProcess;
  t.after(() => firstProcess.runner.close());
  const answers = { ...release, "g2/path_parameters:stageId": { set: "all" } };
  const first = await start(goal(["fabric/8", "fabric/10"]), answers);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop));
  assert.deepEqual(first.confirmation.writes.map((write) => write.step), ["g1"]);
  assert.deepEqual(writes(invoker, "fabric/9"), []);
  const second = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(second.status, "needs_confirmation", JSON.stringify(second.stop));
  assert.notEqual(second.confirmation.digest, first.confirmation.digest);
  assert.deepEqual(writes(invoker, "fabric/9").map((read) => read.values["path:deploymentPipelineId"]), ["p-new"]);
  assert.deepEqual(writes(invoker, "fabric/10"), []);
  await firstProcess.runner.close();
  await disk.releaseAll();
  const resumed = setup(pipelineHandlers(), undefined, planningCorpus(), createRunDisk(root));
  t.after(() => resumed.runner.close());
  let renewed = await resumed.call({ run_id: first.run_id, status: true });
  if (renewed.status === "running") {
    await resumed.runner.idle();
    renewed = await resumed.call({ run_id: first.run_id, status: true });
  }
  assert.equal(renewed.status, "needs_confirmation", JSON.stringify(renewed.stop));
  assert.notEqual(renewed.confirmation.digest, second.confirmation.digest);
  const done = await resumed.call({ run_id: first.run_id, confirm: renewed.confirmation.digest });
  assert.equal(writes(resumed.invoker, "fabric/8").length, 0);
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(writes(resumed.invoker, "fabric/10").map((write) => write.values["path:stageId"]), pipelineStages.map((stage) => stage.id));
  assert.equal(writes(invoker, "fabric/8").length, 1);
});

test("a lookup after a write reads the list bound to the new value, and the write it serves is confirmed with the record it found", async () => {
  const { invoker, start, call } = setup(pipelineHandlers());
  const first = await start(goal(["fabric/8", "fabric/10"]), release);
  assert.equal(first.status, "needs_confirmation");
  assert.deepEqual(first.confirmation.writes.map((entry) => entry.step), ["g1"]);
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/9").length, 0);
  const second = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(second.status, "needs_confirmation");
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "fabric/9").map((entry) => entry.values["path:deploymentPipelineId"]), ["p-new"]);
  assert.deepEqual(second.confirmation.writes.map((entry) => entry.step), ["g2"]);
  assert.deepEqual(second.confirmation.writes[0].shown[0].body, { "path:deploymentPipelineId": "p-new", "path:stageId": "st-test", "body:workspaceId": "ws-abc" });
  assert.deepEqual(second.confirmation.filled_by_earlier_steps.map((entry) => [entry.ref, entry.value]), [["g2/path_parameters:deploymentPipelineId", "p-new"]]);
  assert.deepEqual(second.steps.find((step) => step.step === "g2/path_parameters:stageId").names, ["Test"]);
  assert.match(second.between_stages, /have not been sent/u);
  const done = await call({ run_id: first.run_id, confirm: second.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(writes(invoker, "fabric/8").length, 1);
  assert.equal(writes(invoker, "fabric/10").length, 1);
  assert.equal(done.once, undefined);
});

test("a lookup with no match after a write stops with candidates, and the person's token answer resumes, without sending anything again", async () => {
  const { invoker, start, call } = setup(pipelineHandlers());
  const answers = { ...release, "g2/path_parameters:stageId": { match: { displayName: "Staging" } } };
  const first = await start(goal(["fabric/8", "fabric/10"]), answers);
  const asked = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(asked.status, "needs_answer");
  assert.equal(asked.stop.reason, "no_match");
  assert.deepEqual(asked.outcome.outcomes, { g1: "completed", g2: "not_started" });
  assert.deepEqual(asked.outcome.returned, [{ step: "g1", for: "g2/path_parameters:deploymentPipelineId", value: "p-new" }]);
  assert.match(asked.between_stages, /Nothing further has been sent/u);
  const question = asked.questions[0];
  assert.equal(question.ref, "g2/path_parameters:stageId");
  assert.deepEqual(question.facts.candidates.map((candidate) => candidate.name), ["Development", "Test", "Production"]);
  const token = question.facts.candidates[1].token;
  await assert.rejects(call({ run_id: first.run_id, answers: { "g2/body:workspaceId": { match: { displayName: "XYZ" } } } }), { code: "run_answers_refused" });
  await assert.rejects(call({ run_id: first.run_id, answers: { "g2/path_parameters:stageId": { token: "0".repeat(32) } } }), { code: "run_answers_refused" });
  const still = await call({ run_id: first.run_id, read: { items: true } });
  assert.equal(still.items[0].outcomes.g1, "completed");
  const second = await call({ run_id: first.run_id, answers: { "g2/path_parameters:stageId": { token } } });
  assert.equal(second.status, "needs_confirmation");
  assert.equal(second.confirmation.writes[0].shown[0].body["path:stageId"], "st-test");
  assert.ok(second.stated.some((entry) => entry.ref === "g2/path_parameters:stageId" && entry.chosen === "Test"));
  const done = await call({ run_id: first.run_id, confirm: second.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(writes(invoker, "fabric/8").length, 1);
  assert.equal(writes(invoker, "fabric/10")[0].values["path:stageId"], "st-test");
});

test("a unique similar workspace beyond the preview is suggested, and only the person's answer selects it", async () => {
  const ref = "g1/path_parameters:workspaceId";
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `ws-${i}`, displayName: `Workspace ${i}` }));
  many.push({ id: "ws-finance", displayName: "Finance Reporting" });
  for (const answer of [{ match: { displayName: "Finance Reporting" } }, { id: "ws-finance" }]) {
    const { start, call, invoker } = setup(listHandlers({ "fabric/1": () => completed({ value: many }), "fabric/2": () => completed({ value: [] }) }));
    const paused = await start(goal(["fabric/2"]), { [ref]: { match: { displayName: "Finance Reports" } } });
    assert.match(paused.questions[0].ask, /Did you mean Finance Reporting/u);
    for (const name of ["finance-q4", "FinanceQ4"]) {
      const other = setup(listHandlers({ "fabric/1": () => completed({ value: many }), "fabric/2": () => completed({ value: [] }) }));
      assert.match((await other.start(goal(["fabric/2"]), { [ref]: { match: { displayName: name } } })).questions[0].ask, /Did you mean Finance Reporting/u, name);
    }
    assert.equal(writes(invoker, "fabric/2").length, 0);
    const done = await call({ run_id: paused.run_id, answers: { [ref]: answer } });
    assert.equal(done.status, "completed");
    assert.equal(writes(invoker, "fabric/2")[0].values["path:workspaceId"], "ws-finance");
    assert.equal(writes(invoker, "fabric/1").length, 1);
  }
});

test("after a completed write a corrected name, ID or full-list token can choose beyond the preview without replay", async () => {
  const ref = "g2/path_parameters:stageId";
  const records = Array.from({ length: 23 }, (_, i) => ({ id: `row-${i}`, displayName: i < 2 ? "Shared" : `Row ${i}` }));
  for (const mode of ["name", "id", "token"]) {
    const { start, call, invoker } = setup(pipelineHandlers({ "fabric/9": () => completed({ value: records }) }));
    const first = await start(goal(["fabric/8", "fabric/10"]), release);
    const request = { run_id: first.run_id };
    const asked = await call({ ...request, confirm: first.confirmation.digest });
    assert.equal(asked.status, "needs_answer");
    const all = await call({ ...request, read: { choices: true } });
    assert.equal(all.total, 23);
    const answer = (value) => call({ ...request, answers: { [ref]: value } });
    if (mode !== "token") {
      const missing = await answer({ id: "row-absent" });
      assert.equal(missing.status, "needs_answer");
      const duplicate = await answer({ match: { displayName: "Shared" } });
      assert.deepEqual(duplicate.questions[0].facts.candidates.map((entry) => entry.id), ["row-0", "row-1"]);
    }
    const picked = mode === "token" ? await answer({ token: all.candidates[20].token }) :
      mode === "id" ? await answer({ id: "row-20" }) : await answer({ match: { displayName: "Row 20" } });
    assert.equal(picked.status, "needs_confirmation");
    assert.equal(picked.confirmation.writes[0].shown[0].body["path:stageId"], "row-20");
    assert.equal(writes(invoker, "fabric/10").length, 0);
    assert.equal((await call({ ...request, confirm: picked.confirmation.digest })).status, "completed");
    for (const id of ["fabric/8", "fabric/9", "fabric/10"]) assert.equal(writes(invoker, id).length, 1);
  }
});

test("the same planned-move approval works before and at fifteen minutes and a day later", async () => {
  for (const elapsed of [899999, 900000, 86400000]) {
    let time = 1000;
    const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => completed(null) }), () => time);
    const review = await start(goal(["fabric/3"]), move);
    time += elapsed;
    const approved = { run_id: review.run_id, confirm: review.confirmation.digest };
    const done = await call(approved);
    assert.equal(done.status, "completed");
    assert.equal(writes(invoker, "fabric/3").length, 2);
    await assert.rejects(call(approved), { code: "confirmation_mismatch" });
    assert.equal(writes(invoker, "fabric/3").length, 2);
  }
});

test("an unchanged later stage accepts the original approval and skips the completed folder creation", async () => {
  let time = 1000;
  const { invoker, start, call } = setup(archiveHandlers(), () => time);
  const first = await start(goal(["fabric/6", "fabric/3"]), archiveAll);
  const second = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  time += 86400000;
  const status = await call({ run_id: first.run_id, status: true });
  assert.equal(status.confirmation.digest, second.confirmation.digest);
  assert.equal(status.confirmation.expires_in_ms, undefined);
  const done = await call({ run_id: first.run_id, confirm: second.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.equal(writes(invoker, "fabric/3").length, 2);
});

test("a long pause between approvals rechecks the remaining reports and preserves the created folder", async () => {
  let time = 1000;
  let current = [{ id: "first", displayName: "First", type: "Report" }];
  const { invoker, start, call } = setup(archiveHandlers({ "fabric/2": () => completed({ value: current }) }), () => time);
  const first = await start(goal(["fabric/6", "fabric/3"]), archiveAll);
  const pending = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(pending.status, "needs_confirmation");
  time += 24 * 60 * 60 * 1000;
  current = [{ id: "now", displayName: "Now", type: "Report" }];
  const renewed = await call({ run_id: first.run_id, confirm: pending.confirmation.digest });
  assert.equal(renewed.status, "needs_confirmation");
  assert.ok(renewed.review_changed);
  assert.notEqual(renewed.confirmation.digest, pending.confirmation.digest);
  assert.deepEqual(renewed.confirmation.writes[0].shown[0].body["body:items"], ["now"]);
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.equal(writes(invoker, "fabric/3").length, 0);
  const done = await call({ run_id: first.run_id, confirm: renewed.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.deepEqual(writes(invoker, "fabric/3")[0].values["body:items"], ["now"]);
});

test("concurrent overnight approvals cannot send the same stage twice", async () => {
  let time = 1000;
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => completed(null) }), () => time);
  const review = await start(goal(["fabric/3"]), move);
  time += 86400000;
  const approval = { run_id: review.run_id, confirm: review.confirmation.digest };
  await Promise.allSettled([call(approval), call(approval)]);
  assert.equal((await call({ run_id: review.run_id, status: true })).status, "completed");
  assert.equal(writes(invoker, "fabric/3").length, 2);
});

test("discarding or cancelling during the automatic target recheck withdraws the waiting approval", async () => {
  for (const mode of ["cancel", "discard"]) {
    let time = 1000;
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const { invoker, start, call } = setup(listHandlers({
      "fabric/2": async () => {
        if (time > 1000) { started.resolve(); await release.promise; }
        return completed({ value: items });
      },
      "fabric/3": () => completed(null),
    }), () => time);
    const review = await start(goal(["fabric/3"]), move);
    time += 86400000;
    const approval = call({ run_id: review.run_id, confirm: review.confirmation.digest });
    await started.promise;
    const withdrawing = call({ run_id: review.run_id, [mode]: true });
    release.resolve();
    await assert.rejects(approval, { code: "confirmation_mismatch" });
    assert.equal((await withdrawing).status, "stopped");
    assert.equal(writes(invoker, "fabric/3").length, 0);
  }
});

test("a large once-only stage grants no dependent sends before the complete second review is approved", async () => {
  const records = Array.from({ length: largeSet + 13 }, (_, index) => ({ id: `it-${index}`, displayName: `Report ${index}`, type: "Report" }));
  const { invoker, start, call } = setup(archiveHandlers({ "fabric/2": () => completed({ value: records }) }));
  const first = await start(goal(["fabric/6", "fabric/3"]), archiveAll);
  const run_id = first.run_id;
  assert.equal(first.status, "needs_confirmation");
  assert.deepEqual(first.confirmation.writes.map(({ step, requests }) => [step, requests]), [["g1", 1]]);
  const firstPage = await recordPages(call, run_id, "writes", 1, "confirmation");
  assert.equal(firstPage[0].body["body:displayName"], "Archive");
  assert.deepEqual(writes(invoker, "fabric/6"), []);
  const second = await call({ run_id, confirm: first.confirmation.digest });
  assert.equal(second.status, "needs_confirmation");
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.deepEqual(writes(invoker, "fabric/3"), []);
  assert.notEqual(second.confirmation.digest, first.confirmation.digest);
  assert.equal(second.confirmation.set.count, records.length);
  const reviewed = await recordPages(call, run_id, "writes", Math.ceil(records.length / 2), "confirmation");
  assert.deepEqual(reviewed.flatMap(({ body }) => body["body:items"]), records.map(({ id }) => id));
  assert.ok(reviewed.every(({ step, body }) => step === "g2" && body["path:workspaceId"] === "ws-abc" && body["body:targetFolderId"] === "f-new"));
  assert.deepEqual(writes(invoker, "fabric/3"), []);
  await assert.rejects(call({ run_id, confirm: first.confirmation.digest }), { code: "confirmation_mismatch" });
  const done = await call({ run_id, confirm: second.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.deepEqual(writes(invoker, "fabric/3").map(({ values }) => values), reviewed.map(({ body }) => body));
});

test("late dependent composition failure after an earlier stage never grants approval for the dependent writes", async () => {
  const records = Array.from({ length: largeSet + 9 }, (_, index) => ({ id: `it-${index}`, displayName: `Report ${index}`, type: "Report" }));
  const { invoker, start, call } = setup(archiveHandlers({
    "fabric/2": () => completed({ value: records }),
    refuseCompose: (id, values) => id === "fabric/3" && values["body:items"].includes(records.at(-1).id),
  }));
  const first = await start(goal(["fabric/6", "fabric/3"]), archiveAll);
  const stopped = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.deepEqual([stopped.status, stopped.stop.reason, stopped.stop.facts.operation, stopped.confirmation], ["stopped", "compose_refused", "fabric/3", undefined]);
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.deepEqual(writes(invoker, "fabric/3"), []);
  await assert.rejects(call({ run_id: first.run_id, confirm: first.confirmation.digest }), { code: "confirmation_mismatch" });
});
