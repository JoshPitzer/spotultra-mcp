import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore, createRunDisk } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { settledRunner } from "./support/runs.mjs";

const signal = new AbortController().signal;
const all = (said) => ({ from: "person", said, set: "all" });

function runtime(handlers, disk, corpus = planningCorpus()) {
  const invoker = fakeInvoker(listHandlers(handlers));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), ...(disk ? { disk } : {}) }));
  const call = (request) => runner.handle(request, context, signal);
  const start = async (operations, answers, said) => {
    const goal = { operations, need: { said } };
    const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
    return call({ goal, answers, plan_sha256: plan.plan_sha256 });
  };
  return { invoker, runner, call, start };
}

test("nested bulk requests retain their parent and original target indices through review and reload", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nested-bulk-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const parents = [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }];
  const records = [1, 2, 3].map((index) => ({ id: "shared-" + index, displayName: "Item " + index, type: "Report" }));
  const disk = createRunDisk(root);
  const api = runtime({
    "fabric/1": () => completed({ value: parents }),
    "fabric/2": () => completed({ value: records }),
    "fabric/3": () => completed(null),
  }, disk);
  t.after(() => api.runner.close());
  const pending = await api.start(["fabric/3"], {
    "g1/path_parameters:workspaceId": all("every workspace"),
    "g1/body:items": all("every item"),
  }, "Bulk move every item in every workspace");
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.equal(api.invoker.sent.filter((call) => call.id === "fabric/3").length, 0);
  const writes = await api.call({ run_id: pending.run_id, read: { confirmation: true, limit: 100 } });
  assert.deepEqual(writes.writes.map((write) => [write.parent.id, write.body["path:workspaceId"], write.body["body:items"]]), [
    ["west", "west", ["shared-1", "shared-2"]], ["west", "west", ["shared-3"]],
    ["east", "east", ["shared-1", "shared-2"]], ["east", "east", ["shared-3"]],
  ]);
  const targets = await api.call({ run_id: pending.run_id, read: { targets: true, limit: 100 } });
  assert.deepEqual(targets.targets.map((target) => [target.parent.id, target.id, target.request_item]), [
    ["west", "shared-1", 0], ["west", "shared-2", 0], ["west", "shared-3", 1],
    ["east", "shared-1", 2], ["east", "shared-2", 2], ["east", "shared-3", 3],
  ]);
  const done = await api.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.equal(api.invoker.sent.filter((call) => call.id === "fabric/3").length, 4);
  await disk.releaseAll();
  const recovered = runtime({
    "fabric/1": () => completed({ value: parents }),
    "fabric/2": () => completed({ value: records }),
    "fabric/3": () => { throw new Error("a completed batch must not be repeated"); },
  }, createRunDisk(root));
  t.after(() => recovered.runner.close());
  const reopened = await recovered.call({ run_id: pending.run_id, status: true });
  assert.equal(reopened.status, "completed", JSON.stringify(reopened.stop));
  assert.equal(reopened.run_id, pending.run_id);
  assert.equal(recovered.invoker.sent.filter((call) => call.id === "fabric/3").length, 0);
});

test("a once goal between independent record goals executes in the stated position", async (t) => {
  const calls = [];
  const api = runtime({
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }] }),
    "fabric/2": (values) => { calls.push(["items", values["path:workspaceId"]]); return completed({ value: [] }); },
    "fabric/4": (values) => { calls.push(["folders", values["path:workspaceId"]]); return completed({ value: [] }); },
    "fabric/20": () => { calls.push(["once"]); return completed({ id: "created" }); },
  });
  t.after(() => api.runner.close());
  const pending = await api.start(["fabric/2", "fabric/20", "fabric/4"], {
    "g1/path_parameters:workspaceId": all("every workspace"),
    "g2/body:displayName": { from: "person", said: "create Once", value: "Once" },
    "g3/path_parameters:workspaceId": all("every workspace"),
  }, "List items in every workspace, create Once, then list folders in every workspace");
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(calls, [["items", "west"], ["items", "east"]]);
  const result = await api.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  assert.deepEqual(api.invoker.sent.map((call) => call.id), ["fabric/1", "fabric/2", "fabric/2", "fabric/20", "fabric/4", "fabric/4"]);
  assert.deepEqual(calls, [["items", "west"], ["items", "east"], ["once"], ["folders", "west"], ["folders", "east"]]);
});

test("parent-produced folder IDs reach only that parent's child batches after checkpoint recovery", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "parent-handover-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const parents = [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }];
  const handlers = {
    "fabric/1": () => completed({ value: parents }),
    "fabric/2": () => completed({ value: [1, 2, 3].map((index) => ({ id: "shared-" + index, displayName: "Item " + index, type: "Report" })) }),
    "fabric/6": (values) => completed({ id: "folder-" + values["path:workspaceId"], displayName: "Archive" }),
    "fabric/3": () => completed(null),
  };
  const disk = createRunDisk(root);
  const api = runtime(handlers, disk);
  t.after(() => api.runner.close());
  const first = await api.start(["fabric/6", "fabric/3"], {
    "g1/path_parameters:workspaceId": all("every workspace"),
    "g1/body:displayName": { from: "person", said: "create Archive", value: "Archive" },
    "g2/path_parameters:workspaceId": { from: "person", said: "those workspaces", same_as: "g1/path_parameters:workspaceId" },
    "g2/body:items": all("every report"),
  }, "Create Archive in every workspace and bulk move every report in those workspaces into its new folder");
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop));
  const second = await api.call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(second.status, "needs_confirmation", JSON.stringify(second.stop));
  assert.equal(api.invoker.sent.filter((call) => call.id === "fabric/6").length, 2);
  assert.equal(api.invoker.sent.filter((call) => call.id === "fabric/3").length, 0);
  await disk.releaseAll();
  const recovered = runtime({ ...handlers, "fabric/6": () => { throw new Error("completed parent writes must not repeat"); } }, createRunDisk(root));
  t.after(() => recovered.runner.close());
  let review = await recovered.call({ run_id: first.run_id, status: true });
  if (review.status === "running") { await recovered.runner.idle(); review = await recovered.call({ run_id: first.run_id, status: true }); }
  assert.equal(review.status, "needs_confirmation", JSON.stringify(review.stop));
  const done = await recovered.call({ run_id: first.run_id, confirm: review.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(recovered.invoker.sent.filter((call) => call.id === "fabric/3").map((call) => [call.values["path:workspaceId"], call.values["body:targetFolderId"], call.values["body:items"]]), [
    ["west", "folder-west", ["shared-1", "shared-2"]], ["west", "folder-west", ["shared-3"]],
    ["east", "folder-east", ["shared-1", "shared-2"]], ["east", "folder-east", ["shared-3"]],
  ]);
  assert.equal(recovered.invoker.sent.filter((call) => call.id === "fabric/6").length, 0);
});

test("a completed bulk selection can feed a later scalar scope without repeating its writes", async (t) => {
  const api = runtime({
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }] }),
    "fabric/2": () => completed({ value: [1, 2, 3].map((index) => ({ id: "shared-" + index, displayName: "Item " + index, type: "Report" })) }),
    "fabric/3": () => completed(null),
    "fabric/365": () => completed({ definition: { parts: [] } }),
  });
  t.after(() => api.runner.close());
  const pending = await api.start(["fabric/3", "fabric/365"], {
    "g1/path_parameters:workspaceId": all("every workspace"), "g1/body:items": all("every item"),
    "g2/path_parameters:workspaceId": { from: "person", said: "those workspaces", same_as: "g1/path_parameters:workspaceId" },
    "g2/path_parameters:itemId": { from: "person", said: "those items", same_as: "g1/body:items" },
  }, "Bulk move every item in every workspace and then read the definitions of those items in those workspaces");
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  const done = await api.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  const goals = api.invoker.sent.filter((call) => ["fabric/3", "fabric/365"].includes(call.id));
  assert.deepEqual(goals.map((call) => call.id), [...Array(4).fill("fabric/3"), ...Array(6).fill("fabric/365")]);
  assert.deepEqual(goals.slice(4).map((call) => [call.values["path:workspaceId"], call.values["path:itemId"]]), [
    ["west", "shared-1"], ["west", "shared-2"], ["west", "shared-3"],
    ["east", "shared-1"], ["east", "shared-2"], ["east", "shared-3"],
  ]);
});

test("recovery preserves a completed independent once phase before the later record approval", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "once-phase-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const handlers = {
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }] }),
    "fabric/2": () => completed({ value: [] }),
    "fabric/4": () => completed({ value: [] }),
    "fabric/20": () => completed({ id: "new-workspace" }),
    "fabric/22": () => completed(null),
  };
  const disk = createRunDisk(root);
  const api = runtime(handlers, disk);
  t.after(() => api.runner.close());
  const first = await api.start(["fabric/2", "fabric/20", "fabric/4", "fabric/22"], {
    "g1/path_parameters:workspaceId": all("every workspace"),
    "g2/body:displayName": { from: "person", said: "create Once", value: "Once" },
    "g3/path_parameters:workspaceId": all("every workspace"),
    "g4/path_parameters:workspaceId": all("every workspace"),
  }, "List items in every workspace, create Once, list folders in every workspace, then delete every workspace selected from the initial list");
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop));
  const second = await api.call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(second.status, "needs_confirmation", JSON.stringify(second));
  assert.equal(api.invoker.sent.filter((call) => call.id === "fabric/20").length, 1);
  await disk.releaseAll();
  const recovered = runtime({ ...handlers, "fabric/20": () => { throw new Error("completed once phase must not repeat"); } }, createRunDisk(root));
  t.after(() => recovered.runner.close());
  let review = await recovered.call({ run_id: first.run_id, status: true });
  if (review.status === "running") { await recovered.runner.idle(); review = await recovered.call({ run_id: first.run_id, status: true }); }
  assert.equal(review.status, "needs_confirmation", JSON.stringify(review));
  const done = await recovered.call({ run_id: first.run_id, confirm: review.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.equal(recovered.invoker.sent.filter((call) => call.id === "fabric/20").length, 0);
  assert.deepEqual(recovered.invoker.sent.filter((call) => call.id === "fabric/22").map((call) => call.values["path:workspaceId"]), ["west", "east"]);
});

for (const denied of [false, true]) {
  test(`an independent empty write branch ${denied ? "preserves a failed list's refusal" : "sends no request while the valid branch completes"}`, async (t) => {
    const api = runtime({
      "fabric/1": () => completed({ value: [] }),
      "power-bi/13": () => denied ? { status: "failed", sent: true, http_status: 403 } : completed({ value: [{ id: "source", name: "Source" }] }),
      "power-bi/11": () => completed({ value: [{ id: "report", name: "Sales" }] }),
      "fabric/22": () => { throw new Error("an empty selection must send nothing"); },
      "power-bi/12": () => completed(null),
    });
    t.after(() => api.runner.close());
    const review = await api.start(["fabric/22", "power-bi/12"], {
      "g1/path_parameters:workspaceId": all("every workspace"),
      "g2/path_parameters:groupId": { from: "person", said: "Source", match: { name: "Source" } },
      "g2/path_parameters:reportId": all("every report"),
    }, "Delete every Fabric workspace and every report in Source");
    if (denied) {
      assert.equal(review.confirmation, undefined);
      assert.equal(review.status, "stopped");
      assert.equal(api.invoker.sent.filter((call) => ["fabric/22", "power-bi/12"].includes(call.id)).length, 0);
      return;
    }
    assert.equal(review.status, "needs_confirmation", JSON.stringify(review.stop));
    const done = await api.call({ run_id: review.run_id, confirm: review.confirmation.digest });
    assert.equal(done.status, "completed", JSON.stringify(done.stop));
    assert.deepEqual(api.invoker.sent.filter((call) => ["fabric/22", "power-bi/12"].includes(call.id)).map((call) => call.id), ["power-bi/12"]);
  });
}

test("bulk batches group scalar fields copied from their selected leaf records", async (t) => {
  const corpus = planningCorpus();
  const original = corpus.valueSource;
  const loaded = original("fabric/3");
  const extended = { ...loaded, document: { ...loaded.document, members: [...loaded.document.members, { member: "body:label", required: false, kind: "person", basis: "rule:test" }] } };
  corpus.valueSource = (id) => id === "fabric/3" ? extended : original(id);
  const form = corpus.form;
  corpus.form = async (id) => {
    const result = await form(id);
    return id === "fabric/3" ? { ...result, slot_keys: new Set([...result.slot_keys, "body:label"]) } : result;
  };
  const api = runtime({
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }] }),
    "fabric/2": () => completed({ value: [
      { id: "one", displayName: "first", type: "Report", folderId: "first" },
      { id: "two", displayName: "second", type: "Report", folderId: "second" },
      { id: "three", displayName: "first", type: "Report", folderId: "first" },
    ] }),
    "fabric/3": () => completed(null),
  }, undefined, corpus);
  t.after(() => api.runner.close());
  const review = await api.start(["fabric/3"], {
    "g1/path_parameters:workspaceId": { from: "person", said: "West", match: { displayName: "West" } },
    "g1/body:items": all("every report"),
    "g1/body:label": { from: "person", said: "use each item's displayName as its label", from_record: { set: "g1/body:items", member: "displayName" } },
  }, "Bulk move every report in West, using each item's displayName as its label");
  assert.equal(review.status, "needs_confirmation", JSON.stringify(review.stop));
  const targets = await api.call({ run_id: review.run_id, read: { targets: true, limit: 100 } });
  assert.deepEqual(targets.targets.map((target) => [target.id, target.request_item]), [["one", 0], ["two", 1], ["three", 0]]);
  const done = await api.call({ run_id: review.run_id, confirm: review.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(api.invoker.sent.filter((call) => call.id === "fabric/3").map((call) => [call.values["body:items"], call.values["body:label"]]), [
    [["one", "three"], "first"], [["two"], "second"],
  ]);
});

for (const pairing of ["all", "named", "cross"]) {
  test(`sibling selections ${pairing === "cross" ? "refuse an explicit cross-owner pair" : "pair " + pairing + " combinations only within their native owner"}`, async (t) => {
    const parents = [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }];
    const api = runtime({
      "fabric/1": () => completed({ value: parents }),
      "fabric/2": (values) => completed({ value: [
        { id: "shared", displayName: "Sales", type: "Report" },
        { id: "item-" + values["path:workspaceId"], displayName: "Detail", type: "Report" },
      ] }),
      "fabric/4": (values) => completed({ value: [{ id: pairing === "cross" ? "folder-" + values["path:workspaceId"] : "archive", displayName: "Archive" }] }),
      "fabric/3": () => completed(null),
    });
    t.after(() => api.runner.close());
    const said = "In every workspace pair Archive and Sales only within its workspace, except the test pair folder-west with item-east";
    const goal = { operations: ["fabric/3"], need: { said } };
    const answers = {
      "g1/path_parameters:workspaceId": all("every workspace"),
      "g1/body:items": all("every report"),
      "g1/body:targetFolderId": all("every folder"),
    };
    const undecided = await buildPlan(planningCorpus(), parsePlanRequest({ goal, answers }));
    const question = undecided.questions.find((entry) => entry.answer_forms?.value?.pairs);
    assert.ok(question, JSON.stringify(undecided.questions));
    answers[question.ref] = { from: "person", said, value: pairing === "all" ? "all_combinations" : [pairing === "cross" ? { parent: "folder-west", child: "item-east" } : { parent: "Archive", child: "Sales" }] };
    const review = await api.start(goal.operations, answers, said);
    assert.equal(api.invoker.sent.filter((call) => call.id === "fabric/3").length, 0);
    if (pairing === "cross") {
      assert.equal(review.stop?.reason, "relationship_unresolved", JSON.stringify(review));
      assert.equal(review.confirmation, undefined);
      return;
    }
    assert.equal(review.status, "needs_confirmation", JSON.stringify(review.stop));
    const done = await api.call({ run_id: review.run_id, confirm: review.confirmation.digest });
    assert.equal(done.status, "completed", JSON.stringify(done.stop));
    assert.deepEqual(api.invoker.sent.filter((call) => call.id === "fabric/3").map((call) => [call.values["path:workspaceId"], call.values["body:targetFolderId"], call.values["body:items"]]), parents.map((parent) => [parent.id, "archive", pairing === "all" ? ["shared", "item-" + parent.id] : ["shared"]]));
  });
}


test("from_record projects row fields across every record of a bulk request", async (t) => {
  const api = runtime({
    "power-bi/80": () => completed({ value: ["first", "second", "third"].map((name) => ({ name, currentValue: "old" })) }),
    "power-bi/81": () => completed(null),
  });
  t.after(() => api.runner.close());
  const review = await api.start(["power-bi/81"], {
    "g1/body:updateDetails[].name": all("every parameter"),
    "g1/body:updateDetails[].newValue": { from: "person", said: "set each value to its parameter name", from_record: { set: "g1/body:updateDetails[].name", member: "name" } },
  }, "Set every parameter value to its own name");
  assert.equal(review.status, "needs_confirmation", JSON.stringify(review.stop));
  const done = await api.call({ run_id: review.run_id, confirm: review.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  const sent = api.invoker.sent.filter((call) => call.id === "power-bi/81");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].values["body:updateDetails"], ["first", "second", "third"].map((name) => ({ name, newValue: name })));
});

test("a scoped lookup choice stays with its owner across batches and checkpoint review", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "scoped-pick-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const handlers = {
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }] }),
    "fabric/2": (values) => completed({ value: Array.from({ length: values["path:workspaceId"] === "west" ? 1 : 3 }, (_, index) => ({ id: "item-" + index, displayName: "Item " + index, type: "Report" })) }),
    "fabric/4": (values) => completed({ value: values["path:workspaceId"] === "west" ? [{ id: "west-folder", displayName: "Archive" }] : [{ id: "east-first", displayName: "Archive" }, { id: "east-second", displayName: "Archive" }] }),
    "fabric/3": () => completed(null),
  };
  const disk = createRunDisk(root);
  const api = runtime(handlers, disk);
  t.after(() => api.runner.close());
  const first = await api.start(["fabric/3"], {
    "g1/path_parameters:workspaceId": all("every workspace"), "g1/body:items": all("every item"),
    "g1/body:targetFolderId": { from: "person", said: "its Archive folder", match: { displayName: "Archive" } },
  }, "Move every item in every workspace to its Archive folder");
  assert.equal(first.status, "needs_answer", JSON.stringify(first.stop));
  const question = first.questions[0];
  assert.ok(question.facts.request_item > 0);
  assert.deepEqual(question.facts.candidates.map((candidate) => candidate.id), ["east-first", "east-second"]);
  const token = question.facts.candidates[1].token;
  const reviewed = await api.call({ run_id: first.run_id, answers: { [question.ref]: { from: "person", said: "choose the second Archive in East", token } } });
  assert.equal(reviewed.status, "needs_confirmation", JSON.stringify(reviewed.stop ?? reviewed.questions));
  assert.equal(api.invoker.sent.filter((call) => call.id === "fabric/3").length, 0);
  await disk.releaseAll();
  const recovered = runtime(handlers, createRunDisk(root));
  t.after(() => recovered.runner.close());
  let review = await recovered.call({ run_id: first.run_id, status: true });
  if (review.status === "running") { await recovered.runner.idle(); review = await recovered.call({ run_id: first.run_id, status: true }); }
  assert.equal(review.status, "needs_confirmation", JSON.stringify(review.stop ?? review.questions));
  const done = await recovered.call({ run_id: first.run_id, confirm: review.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(recovered.invoker.sent.filter((call) => call.id === "fabric/3").map((call) => [call.values["path:workspaceId"], call.values["body:targetFolderId"]]), [["west", "west-folder"], ["east", "east-second"], ["east", "east-second"]]);
});

test("an independent producer result survives extra relationship owners on later joined rows", async (t) => {
  const parents = [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }];
  const api = runtime({
    "fabric/1": () => completed({ value: parents }),
    "fabric/2": (values) => completed({ value: [{ id: "item-" + values["path:workspaceId"], displayName: "Report", type: "Report" }] }),
    "fabric/6": (values) => completed({ id: "folder-" + values["path:workspaceId"], displayName: "Archive" }),
    "fabric/3": () => completed(null),
  });
  t.after(() => api.runner.close());
  const said = "Create Archive in every source workspace, then for every destination workspace move every report with every source's created folder, using all combinations explicitly";
  const goal = { operations: ["fabric/6", "fabric/3"], need: { said } };
  const answers = {
    "g1/path_parameters:workspaceId": all("every source workspace"),
    "g1/body:displayName": { from: "person", said: "Create Archive", value: "Archive" },
    "g2/path_parameters:workspaceId": all("every destination workspace"),
    "g2/body:items": all("every report"),
  };
  const initial = await buildPlan(planningCorpus(), parsePlanRequest({ goal, answers }));
  const relationships = initial.questions.filter((question) => question.answer_forms?.value?.all_combinations);
  assert.ok(relationships.length > 0, JSON.stringify(initial.questions));
  for (const question of relationships) answers[question.ref] = { from: "person", said, value: "all_combinations" };
  let view = await api.start(goal.operations, answers, said);
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.stop));
  let approvals = 0;
  while (view.status === "needs_confirmation" && approvals++ < 4) view = await api.call({ run_id: view.run_id, confirm: view.confirmation.digest });
  assert.equal(view.status, "completed", JSON.stringify(view.stop ?? view.questions));
  assert.equal(api.invoker.sent.filter((call) => call.id === "fabric/6").length, 2);
  const moves = api.invoker.sent.filter((call) => call.id === "fabric/3").map((call) => [call.values["path:workspaceId"], call.values["body:targetFolderId"], call.values["body:items"]]);
  assert.deepEqual(moves.sort(), [
    ["west", "folder-west", ["item-west"]], ["west", "folder-east", ["item-west"]],
    ["east", "folder-west", ["item-east"]], ["east", "folder-east", ["item-east"]],
  ].sort());
});
