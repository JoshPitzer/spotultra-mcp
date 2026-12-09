import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { readFile } from "node:fs/promises";
import { completed, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { setup, continuePaused, recordPages, goal, writes } from "./support/run-scenarios.mjs";

const tools = JSON.parse(await readFile(new URL("../config/tools.json", import.meta.url), "utf8"));

const largeSet = 256;

const abc = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

const move = {
  ...abc,
  "g1/body:items": { set: { where: { type: "report" } } },
  "g1/body:targetFolderId": { match: { displayName: "Archive" } },
};

const cloneDelete = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } },
  "g1/path_parameters:reportId": { set: "all" },
  "g1/body:targetWorkspaceId": { match: { name: "XYZ" } },
  "g1/body:name": { from_record: { set: "g1/path_parameters:reportId", member: "name" } },
  "g2/path_parameters:groupId": { same_as: "g1/path_parameters:groupId" },
  "g2/path_parameters:reportId": { same_as: "g1/path_parameters:reportId" },
};

const deleteAll = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } },
  "g1/path_parameters:reportId": { set: "all" },
};

const deleteGoal = goal(["power-bi/12"]);

const manyReports = Array.from({ length: 10 }, (_, index) => ({ id: `m-${index}`, name: `Report ${index}` }));

const ownedByOther = { status: "failed", sent: true, http_status: 403, error: { code: "api_error_response", http_status: 403, error_code: "InsufficientPrivileges", error_message: "The caller is not the owner.", error_text: "x".repeat(4096) } };

function deleteHandlers(failing, records = manyReports, outcome = ownedByOther) {
  return listHandlers({ "power-bi/11": () => completed({ value: records }), "power-bi/12": (values) => failing.includes(values["path:reportId"]) ? outcome : completed(null) });
}

function deletedReports(invoker) {
  return writes(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]);
}

const archive = {
  "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } },
  "g1/body:displayName": { value: "Archive" },
};

const archiveAll = { ...archive, "g2/body:items": { set: { where: { type: "report" } } } };

function archiveHandlers(overrides = {}) {
  return listHandlers({ "fabric/6": () => completed({ id: "f-new", displayName: "Archive" }), "fabric/3": () => completed(null), "fabric/7": () => completed(null), ...overrides });
}

test("a goal can expand past 64 steps and its final write still needs confirmation", async () => {
  const { invoker, start } = setup(listHandlers());
  const reads = Array(33).fill("fabric/2");
  const operations = [...reads, "fabric/20"];
  const answers = Object.fromEntries(reads.map((_, index) => [
    `g${index + 1}/path_parameters:workspaceId`, abc["g1/path_parameters:workspaceId"],
  ]));
  answers["g34/body:displayName"] = { value: "Example" };
  const request = goal(operations);
  const plan = await buildPlan(planningCorpus(), parsePlanRequest({ goal: request, answers }));
  assert.equal(plan.steps.length, 67);
  const pending = await start(request, answers);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(writes(invoker, "fabric/20").length, 0);
});

test("a set write stops for confirmation, is split at the element limit and runs once against the exact digest", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => completed(null) }));
  const pending = await start(goal(["fabric/3"]), move);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(writes(invoker, "fabric/3").length, 0);
  const confirmation = pending.confirmation;
  assert.equal(confirmation.set.count, 3);
  assert.deepEqual(confirmation.set.targets.map((target) => target.name), ["Sales", "Costs", "Margins"]);
  assert.equal(confirmation.writes[0].requests, 2);
  assert.match(confirmation.separate_requests, /2 separate requests of at most 2/u);
  assert.ok(pending.stated.some((entry) => entry.ref === "g1/body:items"));
  assert.equal(confirmation.stated, undefined);
  await assert.rejects(call({ run_id: pending.run_id, confirm: "0".repeat(64) }), { code: "confirmation_mismatch" });
  assert.equal(writes(invoker, "fabric/3").length, 0);
  const done = await call({ run_id: pending.run_id, confirm: confirmation.digest });
  assert.equal(done.status, "completed");
  const sent = writes(invoker, "fabric/3");
  assert.deepEqual(sent.map((entry) => entry.values["body:items"]), [["it-1", "it-2"], ["it-4"]]);
  assert.ok(sent.every((entry) => entry.values["path:workspaceId"] === "ws-abc" && entry.values["body:targetFolderId"] === "f-2"));
  await assert.rejects(call({ run_id: pending.run_id, confirm: confirmation.digest }), { code: "confirmation_mismatch" });
  assert.equal(writes(invoker, "fabric/3").length, 2);
  await assert.rejects(call({ run_id: pending.run_id, answers: abc }), { code: "run_answers_refused" });
});

test("several operations per record run in order, each later step only after its record's earlier step completed", async () => {
  const { invoker, start, call } = setup(listHandlers({
    "power-bi/10": (values) => values["path:reportId"] === "r-2" ? { status: "failed", sent: true, http_status: 409, error: { code: "api_error_response" } } : completed({ id: "copy" }),
    "power-bi/12": () => completed(null),
  }));
  const pending = await start(goal(["power-bi/10", "power-bi/12"]), cloneDelete);
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/13").map((entry) => entry.values["query:$skip"]), [0, 2]);
  const steps = Object.fromEntries(pending.confirmation.writes.map((entry) => [entry.step, entry]));
  assert.equal(steps.g1.requests, 3);
  assert.equal(steps.g2.requests, 3);
  assert.match(steps.g2.condition, /g1/u);
  assert.deepEqual(steps.g1.shown.map((entry) => entry.body["body:name"]), ["Sales", "Costs", "Margins"]);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "failed");
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/10" || entry.id === "power-bi/12").map((entry) => [entry.id, entry.values["path:reportId"]]), [["power-bi/10", "r-1"], ["power-bi/12", "r-1"], ["power-bi/10", "r-2"]]);
  assert.deepEqual(done.items.map((item) => [item.item, item.outcomes.g1, item.outcomes.g2]), [["Sales", "completed", "completed"], ["Costs", "failed", "not_sent"], ["Margins", "not_sent", "not_sent"]]);
  assert.equal(invoker.sent.find((entry) => entry.id === "power-bi/10").values["body:targetWorkspaceId"], "g-xyz");
});

test("a third write per record names every earlier write it waits for, not only the first", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/10": () => completed({ id: "copy" }), "power-bi/12": () => completed(null) }));
  const answers = {
    ...cloneDelete,
    "g3/path_parameters:groupId": { same_as: "g1/path_parameters:groupId" },
    "g3/path_parameters:reportId": { same_as: "g1/path_parameters:reportId" },
  };
  const pending = await start(goal(["power-bi/10", "power-bi/12", "power-bi/12"]), answers);
  assert.equal(pending.status, "needs_confirmation");
  const steps = Object.fromEntries(pending.confirmation.writes.map((entry) => [entry.step, entry]));
  assert.equal(steps.g2.condition, "Sent for a record only if g1 completed for it.");
  assert.match(steps.g3.condition, /: g1, g2\.$/u);
  const page = await call({ run_id: pending.run_id, read: { confirmation: true, limit: 100 } });
  assert.deepEqual(page.writes.map((entry) => [entry.step, entry.after]), Array.from({ length: 3 }, () => [["g1", undefined], ["g2", ["g1"]], ["g3", ["g1", "g2"]]]).flat());
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(invoker.sent.filter((entry) => entry.id === "power-bi/12").length, 6);
});

test("one plan carries 104 goals of four answers each to a single confirmation", async () => {
  const goals = 104;
  const { invoker, start, call } = setup(listHandlers({ "power-bi/10": () => completed({ id: "copy" }) }));
  const answers = Object.fromEntries(Array.from({ length: goals }, (_, index) => {
    const step = `g${index + 1}`;
    return [
      [`${step}/path_parameters:groupId`, { match: { name: "ABC" } }],
      [`${step}/path_parameters:reportId`, { match: { name: "Sales" } }],
      [`${step}/body:targetWorkspaceId`, { match: { name: "XYZ" } }],
      [`${step}/body:name`, { value: `Copy ${index + 1}` }],
    ];
  }).flat());
  const pending = await start(goal(Array.from({ length: goals }, () => "power-bi/10")), answers);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.equal(pending.confirmation.writes.length, goals);
  assert.equal(writes(invoker, "power-bi/10").length, 0);
  const dropped = await call({ run_id: pending.run_id, discard: true });
  assert.equal(dropped.released, goals);
});

test("records a write cannot take are left out and shown by name in the confirmation", async () => {
  const { start } = setup(listHandlers({ "fabric/5": () => completed(null) }));
  const pending = await start(goal(["fabric/5"]), { ...abc, "g1/body:items": { set: "all" } });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, 3);
  assert.deepEqual(pending.confirmation.set.excluded, [{ says: 'Records left out because the operation accepts only records whose type is one of ["Report"]: Model. Why: Only reports are supported.', count: 1, names: ["Model"] }]);
  assert.deepEqual(pending.confirmation.writes[0].shown[0].body["body:items"], ["it-1", "it-2", "it-4"]);
});

test("an empty set stops and a large array selection completes in bounded requests", async () => {
  const empty = setup(listHandlers({ "fabric/3": () => completed(null) }));
  const none = await empty.start(goal(["fabric/3"]), { ...move, "g1/body:items": { set: { where: { type: "lakehouse" } } } });
  assert.equal(none.status, "stopped");
  assert.equal(none.stop.reason, "empty_set");
  assert.equal(writes(empty.invoker, "fabric/3").length, 0);
  const many = Array.from({ length: largeSet + 17 }, (_, index) => ({ id: `it-${index}`, displayName: `Item ${index}`, type: "Report" }));
  const large = setup(listHandlers({ "fabric/2": () => completed({ value: many }), "fabric/3": () => completed(null) }));
  const pending = await large.start(goal(["fabric/3"]), move);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, many.length);
  assert.deepEqual(writes(large.invoker, "fabric/3"), []);
  const requests = await recordPages(large.call, pending.run_id, "writes", Math.ceil(many.length / 2), "confirmation");
  const targets = await recordPages(large.call, pending.run_id, "targets", many.length);
  assert.deepEqual(targets.map((target) => [target.id, target.request_item]), many.map((item, index) => [item.id, Math.floor(index / 2)]));
  assert.deepEqual(requests.flatMap((write) => write.body["body:items"]), many.map((item) => item.id));
  const done = await large.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(large.invoker, "fabric/3").map((entry) => entry.values), requests.map((request) => request.body));
});

test("a condition on another resource is resolved by name before the set is selected", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/3": () => completed(null) }));
  const pending = await start(goal(["fabric/3"]), { ...move, "g1/body:items": { set: { where: { folderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.name), ["Sales", "Model", "Margins"]);
  assert.ok(invoker.sent.some((entry) => entry.id === "fabric/4"));
});

test("a write that depends on an earlier write's result is confirmed separately after the earlier one completes", async () => {
  const { invoker, start, call } = setup({ "fabric/20": () => completed({ id: "ws-new" }), "fabric/21": () => completed(null) });
  const first = await start(goal(["fabric/20", "fabric/21"]), { "g1/body:displayName": { value: "Lab" } });
  assert.equal(first.status, "needs_confirmation");
  assert.deepEqual(first.confirmation.writes.map((entry) => entry.step), ["g1"]);
  const second = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(second.status, "needs_confirmation");
  assert.deepEqual(second.confirmation.writes.map((entry) => entry.step), ["g2"]);
  assert.equal(second.confirmation.writes[0].shown[0].body["path:workspaceId"], "ws-new");
  assert.equal(writes(invoker, "fabric/21").length, 0);
  const done = await call({ run_id: first.run_id, confirm: second.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(writes(invoker, "fabric/21").length, 1);
});

test("named elements are split at the per-request limit like a set and held to the element requirements", async () => {
  const limited = setup(listHandlers({ "fabric/3": () => completed(null) }));
  const tooMany = await limited.start(goal(["fabric/3"]), { ...abc, "g1/body:items": { each: ["Sales", "Costs", "Margins"].map((name) => ({ match: { displayName: name } })) } });
  assert.equal(tooMany.status, "needs_confirmation");
  assert.equal(tooMany.confirmation.writes[0].requests, 2);
  assert.match(tooMany.confirmation.separate_requests, /2 separate requests of at most 2/u);
  const split = await limited.call({ run_id: tooMany.run_id, confirm: tooMany.confirmation.digest });
  assert.equal(split.status, "completed");
  assert.deepEqual(writes(limited.invoker, "fabric/3").map((entry) => entry.values["body:items"]), [["it-1", "it-2"], ["it-4"]]);
  const required = setup(listHandlers({ "fabric/5": () => completed(null) }));
  const wrong = await required.start(goal(["fabric/5"]), { ...abc, "g1/body:items": { each: [{ match: { displayName: "Model" } }] } });
  assert.equal(wrong.status, "stopped");
  assert.equal(wrong.stop.reason, "element_requirement");
  assert.match(wrong.stop.detail, /Model/u);
  assert.equal(writes(required.invoker, "fabric/5").length, 0);
});

test("a value copied from the selected record must be one the consumer allows, and array elements are built per record", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/50": () => completed(null) }));
  const allowed = await start(goal(["fabric/50"]), { ...abc, "g1/body:items[].id": { each: [{ match: { displayName: "Sales" } }] } });
  assert.equal(allowed.status, "needs_confirmation");
  assert.deepEqual(allowed.confirmation.writes[0].shown[0].body["body:items"], [{ id: "it-1", type: "Report" }]);
  const refused = await start(goal(["fabric/50"]), { ...abc, "g1/body:items[].id": { each: [{ match: { displayName: "Model" } }] } });
  assert.equal(refused.status, "stopped");
  assert.equal(refused.stop.reason, "not_allowed_copy");
  assert.equal(writes(invoker, "fabric/50").length, 0);
});

test("a set cannot be split when the inputs sharing its limit already fill a request", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/52": () => completed(null) }));
  const result = await start(goal(["fabric/52"]), {
    ...abc,
    "g1/body:items": { set: { where: { type: "report" } } },
    "g1/body:others": { each: [{ match: { displayName: "Sales" } }, { match: { displayName: "Costs" } }] },
  });
  assert.equal(result.status, "stopped");
  assert.equal(result.stop.reason, "element_limit");
  assert.equal(writes(invoker, "fabric/52").length, 0);
});

test("a pending confirmation can be discarded: nothing is sent, its writes are released and the run ends stopped", async () => {
  const { invoker, start, call } = setup(deleteHandlers([]));
  const pending = await start(deleteGoal, deleteAll);
  await assert.rejects(call({ run_id: pending.run_id, discard: true, continue: true }), { code: "run_request_invalid" });
  const dropped = await call({ run_id: pending.run_id, discard: true });
  assert.equal(dropped.status, "stopped");
  assert.equal(dropped.stop.reason, "discarded");
  assert.match(dropped.stop.detail, /Nothing was sent/u);
  assert.equal(dropped.confirmation, undefined);
  assert.equal(deletedReports(invoker).length, 0);
  assert.equal(invoker.released.filter((id) => id === "power-bi/12").length, manyReports.length);
  assert.deepEqual(dropped, { run_id: pending.run_id, status: "stopped", plan_sha256: pending.plan_sha256, stop: dropped.stop, released: manyReports.length, record_count: manyReports.length });
  assert.equal((await call({ run_id: pending.run_id, read: { not_completed: true } })).total, 0);
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.digest }), { code: "confirmation_mismatch" });
  await assert.rejects(call({ run_id: pending.run_id, discard: true }), { code: "run_not_waiting" });
  assert.equal(deletedReports(invoker).length, 0);
});

test("discarding the second confirmation of a staged run leaves the first stage's write as it is and says so", async () => {
  const { invoker, start, call } = setup(archiveHandlers());
  const first = await start(goal(["fabric/6", "fabric/3"]), archiveAll);
  const second = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  const dropped = await call({ run_id: first.run_id, discard: true });
  assert.equal(dropped.status, "stopped");
  assert.match(dropped.stop.detail, /Writes this run sent earlier are done and stay as they are/u);
  assert.equal(dropped.once[0].outcome, "completed");
  assert.equal(writes(invoker, "fabric/3").length, 0);
  await assert.rejects(call({ run_id: first.run_id, confirm: second.confirmation.digest }), { code: "confirmation_mismatch" });
});

test("the run tool offers discard and the read of the records a step read", () => {
  const run = tools.tools.find((tool) => tool.name === "operation_run");
  assert.deepEqual(run.input_schema.properties.discard.const, true);
  assert.deepEqual(run.input_schema.properties.read.properties.records_read.const, true);
  assert.match(run.description, /discard to drop a confirmation/u);
});

test("a retained stage digest cannot dispatch a request that changes on revalidation", async () => {
  const records = Array.from({ length: largeSet + 9 }, (_, index) => ({ id: `a-${index}`, name: `Report ${index}` }));
  const { invoker, start, call } = setup(deleteHandlers([], records));
  const pending = await continuePaused(call, await start(deleteGoal, deleteAll));
  assert.equal(pending.status, "needs_confirmation");
  const compose = invoker.compose;
  invoker.compose = (target) => compose(target.plane === "power-bi" && target.id === "12" && target.values["path:reportId"] === records[0].id
    ? { ...target, values: { ...target.values, "path:reportId": "changed" } }
    : target);
  const stopped = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual([stopped.status, stopped.stop.reason, stopped.stop.facts.record], ["stopped", "compose_refused", records[0].name]);
  assert.deepEqual(deletedReports(invoker), []);
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.digest }), { code: "confirmation_mismatch" });
});

test("an ambiguous replacement selection invalidates pending approval and a withdrawn selection sends nothing", async () => {
  const records = Array.from({ length: largeSet + 9 }, (_, index) => ({ id: `it-${index}`, displayName: `Report ${index}`, type: "Report" }));
  const { invoker, start, call } = setup(listHandlers({ "fabric/2": () => completed({ value: records }), "fabric/3": () => completed(null) }));
  const pending = await continuePaused(call, await start(goal(["fabric/3"]), move));
  assert.equal(pending.status, "needs_confirmation");
  const run_id = pending.run_id;
  await assert.rejects(call({ run_id, answers: { "g1/body:items": { set: {} } } }));
  assert.deepEqual(writes(invoker, "fabric/3"), []);
  const ambiguous = await call({ run_id, answers: { "g1/path_parameters:workspaceId": { match: { displayName: "dup" } } } });
  assert.deepEqual([ambiguous.status, ambiguous.confirmation], ["needs_answer", undefined]);
  await assert.rejects(call({ run_id, confirm: pending.confirmation.digest }), { code: "confirmation_mismatch" });
  const withdrawn = await call({ run_id, answers: {
    ...abc,
    "g1/body:items": { set: { where: { type: "lakehouse" } } },
  } });
  assert.deepEqual([withdrawn.status, withdrawn.stop.reason, withdrawn.confirmation], ["stopped", "empty_set", undefined]);
  assert.deepEqual(writes(invoker, "fabric/3"), []);
});
