import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore, createRunDisk } from "../dist/src/runs/index.js";
import { recordName } from "../dist/src/runs/match.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { completed, connectionHandlers, connections as connectionRecords, context, fakeInvoker, groups, items, listHandlers, namedConnections, otherContext, planningCorpus, refreshes, refreshHandlers, roleAssignments, roleHandlers, stages as pipelineStages, workspaces } from "./fixtures/chains.mjs";
import { running, settledRunner } from "./support/runs.mjs";

const signal = new AbortController().signal;
const tools = JSON.parse(await readFile(new URL("../config/tools.json", import.meta.url), "utf8"));
const largeSet = 256;
const runLimits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));

function setup(handlers, now, corpus = planningCorpus(), disk) {
  const invoker = fakeInvoker(handlers);
  const sleeps = [];
  const runner = settledRunner(createRunner({ corpus, invoker, ...(disk ? { disk } : {}), store: createRunStore(now), sleep: async (milliseconds) => { sleeps.push(milliseconds); }, ...(now === undefined ? {} : { now }) }));
  async function start(goal, answers, extra = {}) {
    const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    return runner.handle({ plan_sha256: plan.plan_sha256, goal, answers, ...extra }, context, signal);
  }
  const call = (request, as = context) => runner.handle(request, as, signal);
  return { invoker, runner, start, call, sleeps };
}

async function continuePaused(call, initial, phase) {
  let view = initial;
  for (let count = 0; view.status === "paused" && count < 12; count += 1) {
    if (phase !== undefined) phase(view);
    view = await call({ run_id: initial.run_id, continue: true });
    assert.equal(view.run_id, initial.run_id);
  }
  assert.notEqual(view.status, "paused", JSON.stringify(view.stop));
  return view;
}

async function recordPages(call, run_id, key, total, selector = key) {
  let offset = 0;
  const rows = [];
  do {
    const page = await call({ run_id, read: { [selector]: true, offset, limit: 100 } });
    assert.deepEqual([page.run_id, page.offset, page.total], [run_id, offset, total]);
    assert.ok(page[key].length > 0);
    assert.ok(Buffer.byteLength(JSON.stringify(page[key])) <= runLimits.record_batch.manifest_page_bytes);
    rows.push(...page[key]);
    offset = page.next_offset;
    if (offset != null) assert.equal(offset, rows.length);
  } while (offset != null);
  assert.equal(rows.length, total);
  return rows;
}

function goal(operations, need) {
  return { operations, need: { said: need } };
}

function writes(invoker, id) {
  return invoker.sent.filter((call) => call.id === id);
}

const abc = { "g1/path_parameters:workspaceId": { from: "person", said: "workspace ABC", match: { displayName: "ABC" } } };
const move = {
  ...abc,
  "g1/body:items": { from: "person", said: "every report", set: { where: { type: "report" } } },
  "g1/body:targetFolderId": { from: "person", said: "into Archive", match: { displayName: "Archive" } },
};
const cloneDelete = {
  "g1/path_parameters:groupId": { from: "person", said: "from workspace ABC", match: { name: "ABC" } },
  "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
  "g1/body:targetWorkspaceId": { from: "person", said: "to workspace XYZ", match: { name: "XYZ" } },
  "g1/body:name": { from: "person", said: "keep their names", from_record: { set: "g1/path_parameters:reportId", member: "name" } },
  "g2/path_parameters:groupId": { from: "person", said: "move them", same_as: "g1/path_parameters:groupId" },
  "g2/path_parameters:reportId": { from: "person", said: "move them", same_as: "g1/path_parameters:reportId" },
};

test("a read-only chain looks up the named workspace, reads the goal list to its end and completes", async () => {
  const { invoker, start, call } = setup(listHandlers());
  const result = await start(goal(["fabric/2"], "what is in workspace ABC"), abc);
  assert.equal(result.status, "completed");
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/1", "fabric/2"]);
  assert.equal(invoker.sent[1].values["path:workspaceId"], "ws-abc");
  assert.equal(result.result.total, items.length);
  assert.equal(result.result.list_complete, true);
  const lookup = result.steps.find((step) => step.step === "g1/path_parameters:workspaceId");
  assert.deepEqual(lookup.names, ["ABC"]);
  const held = await call({ run_id: result.run_id, read: { step: "g1", offset: 1, limit: 2 } });
  assert.equal(held.total, items.length);
  assert.deepEqual(held.records.map((record) => record.id), ["it-2", "it-3"]);
});

test("a goal can expand past 64 steps and its final write still needs confirmation", async () => {
  const { invoker, start } = setup(listHandlers());
  const reads = Array(33).fill("fabric/2");
  const operations = [...reads, "fabric/20"];
  const answers = Object.fromEntries(reads.map((_, index) => [
    `g${index + 1}/path_parameters:workspaceId`, abc["g1/path_parameters:workspaceId"],
  ]));
  answers["g34/body:displayName"] = { from: "person", said: "Example", value: "Example" };
  const request = goal(operations, "List items in workspace ABC and create workspace Example");
  const plan = await buildPlan(planningCorpus(), parsePlanRequest({ goal: request, answers }));
  assert.equal(plan.steps.length, 67);
  const pending = await start(request, answers);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(writes(invoker, "fabric/20").length, 0);
});

test("a name that matches nothing or several stops with a question and the person's chosen candidate resumes the run", async () => {
  const none = setup(listHandlers());
  const missing = await none.start(goal(["fabric/2"], "what is in workspace Nope"), { "g1/path_parameters:workspaceId": { from: "person", said: "workspace Nope", match: { displayName: "Nope" } } });
  assert.equal(missing.status, "needs_answer");
  assert.equal(missing.questions[0].ref, "g1/path_parameters:workspaceId");
  assert.deepEqual(none.invoker.sent.map((entry) => entry.id), ["fabric/1"]);
  const forms = missing.questions[0].facts;
  assert.deepEqual(missing.questions[0].answer_forms, { id: true, token: true, match: ["displayName"] });
  assert.deepEqual(forms.candidates.map((candidate) => candidate.name), workspaces.map((workspace) => workspace.displayName));
  assert.equal(forms.candidates_are, "all_records");
  assert.equal(forms.records_read, workspaces.length);
  assert.equal(forms.list_complete, true);
  assert.equal(missing.questions[0].ask, "No record of /v1/workspaces (fabric/1) has displayName \"Nope\". Only the records the signed-in account can access were read. A record that is not in this list can be given only by its ID; the run then checks the ID by reading it. Every record of the list is offered as a candidate; the person must choose one.");
  assert.equal(missing.questions[0].why, "Required by fabric/2 (Items_List).");
  const lookedUp = await none.call({ run_id: missing.run_id, read: { step: "g1/path_parameters:workspaceId" } });
  assert.equal(lookedUp.total, workspaces.length);
  assert.equal(lookedUp.list_complete, true);
  assert.deepEqual(lookedUp.records.map((record) => record.id), workspaces.map((workspace) => workspace.id));
  const picked = await none.call({ run_id: missing.run_id, answers: { "g1/path_parameters:workspaceId": { from: "person", said: "the XYZ one", token: forms.candidates[1].token } } });
  assert.equal(picked.status, "completed");
  assert.equal(none.invoker.sent.at(-1).values["path:workspaceId"], "ws-xyz");
  const several = setup(listHandlers());
  const ambiguous = await several.start(goal(["fabric/2"], "what is in workspace dup"), { "g1/path_parameters:workspaceId": { from: "person", said: "workspace dup", match: { displayName: "dup" } } });
  assert.equal(ambiguous.status, "needs_answer");
  assert.equal(ambiguous.questions[0].ask, "Several records of /v1/workspaces (fabric/1) have displayName \"dup\". The person must choose one.");
  assert.equal(ambiguous.questions[0].facts.candidates_are, "matching_records");
  const candidates = ambiguous.questions[0].facts.candidates;
  assert.deepEqual(candidates.map((candidate) => candidate.name), ["Dup", "dup"]);
  const chosen = await several.call({ run_id: ambiguous.run_id, answers: { "g1/path_parameters:workspaceId": { from: "person", said: "the lower-case one", token: candidates[1].token } } });
  assert.equal(chosen.status, "completed");
  assert.equal(several.invoker.sent.at(-1).values["path:workspaceId"], "ws-dup-2");
});

const connectionRef = "g1/path_parameters:connectionId";
const namedHandlers = (records = namedConnections) => connectionHandlers({ "fabric/70": () => completed({ value: records }) });
const byType = (type, said = `the ${type} connection`) => ({ [connectionRef]: { from: "person", said, match: { "connectionDetails.type": type } } });

test("a record named by a field other than its name is selected when exactly one record has the value, and the write waits for confirmation", async () => {
  const { invoker, start, call } = setup(namedHandlers());
  const pending = await start(goal(["fabric/71"], "delete the mysql connection"), byType("mysql"));
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/70"]);
  assert.deepEqual(pending.steps.find((step) => step.step === connectionRef).names, ["CTU TPCDS"]);
  assert.ok(pending.confirmation.stated.some((entry) => entry.said === "the mysql connection"));
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/71").map((entry) => entry.values["path:connectionId"]), ["n-1"]);
});

test("a field several records share stops with those records as candidates, each told apart by the fields a record can be named by, and never picks", async () => {
  const { invoker, start, call } = setup(namedHandlers());
  const asked = await start(goal(["fabric/71"], "delete the AzureBlobs connection"), byType("AzureBlobs"));
  assert.equal(asked.status, "needs_answer");
  assert.equal(writes(invoker, "fabric/71").length, 0);
  const question = asked.questions[0];
  assert.equal(question.ref, connectionRef);
  assert.equal(question.ask, "Several records of /v1/connections (fabric/70) have connectionDetails.type \"AzureBlobs\". The person must choose one.");
  const forms = question.facts;
  assert.deepEqual(question.answer_forms, { id: true, token: true, match: ["displayName", "connectionDetails.path", "connectionDetails.type"] });
  assert.equal(forms.candidates_are, "matching_records");
  assert.equal(forms.candidate_count, 3);
  assert.equal(forms.candidates_cut_short, false);
  assert.deepEqual(forms.candidates.map((candidate) => candidate.name), ["https://one.example/a", "https://one.example/b", "Archive"]);
  assert.deepEqual(forms.candidates.map((candidate) => candidate.show["connectionDetails.path"]), [undefined, undefined, undefined]);
  assert.deepEqual(forms.candidates.map((candidate) => candidate.show["connectionDetails.type"]), ["AzureBlobs", "azureblobs", "AzureBlobs"]);
  assert.deepEqual(forms.candidates.map((candidate) => candidate.id), ["n-2", "n-3", "n-4"]);
  assert.deepEqual(forms.candidates.map((candidate) => [candidate.no_name ?? false, candidate.named_by]), [[true, "connectionDetails.path"], [true, "connectionDetails.path"], [false, undefined]]);
  const pending = await call({ run_id: asked.run_id, answers: { [connectionRef]: { from: "person", said: "the second one", token: forms.candidates[1].token } } });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(writes(invoker, "fabric/71").length, 0);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/71").map((entry) => entry.values["path:connectionId"]), ["n-3"]);
});

test("every record a pending write acts on is among the confirmation's targets, however it was chosen: by a name, by its ID, by a candidate's token or by a condition", async () => {
  const targetOf = (pending) => [...(pending.confirmation.targets ?? []), ...(pending.confirmation.set?.targets ?? [])].map((target) => [target.name, target.id]);
  const named = setup(namedHandlers());
  const byName = await named.start(goal(["fabric/71"], "delete the Archive connection"), { [connectionRef]: { from: "person", said: "delete the Archive connection", match: { displayName: "Archive" } } });
  assert.deepEqual(targetOf(byName), [["Archive", "n-4"]]);
  const stated = setup(namedHandlers());
  const byId = await stated.start(goal(["fabric/71"], "delete the connection n-4"), { [connectionRef]: { from: "person", said: "delete the connection n-4", id: "n-4" } });
  assert.deepEqual(targetOf(byId), [["Archive", "n-4"]]);
  const asking = setup(namedHandlers());
  const asked = await asking.start(goal(["fabric/71"], "delete the AzureBlobs connection"), byType("AzureBlobs"));
  const candidate = asked.questions[0].facts.candidates[2];
  const byToken = await asking.call({ run_id: asked.run_id, answers: { [connectionRef]: { from: "person", said: "the Archive one", token: candidate.token } } });
  assert.equal(byToken.status, "needs_confirmation");
  assert.deepEqual(targetOf(byToken), [["Archive", "n-4"]]);
  assert.equal(byToken.confirmation.targets[0].chosen, true);
  assert.equal(byToken.confirmation.targets[0].list, "/v1/connections");
  const several = setup(namedHandlers());
  const bySet = await several.start(goal(["fabric/71"], "delete every connection named Archive"), { [connectionRef]: { from: "person", said: "delete every connection named Archive", set: { where: { displayName: "Archive" } } } });
  assert.equal(bySet.status, "needs_confirmation", JSON.stringify(bySet.stop));
  assert.deepEqual(targetOf(bySet), [["Archive", "n-4"]]);
});

test("a list that returns no value of the member a record was named by says so, does not call the name wrong, and stops offering that member", async () => {
  const bare = [{ id: "n-1", connectionDetails: { type: "MySql", path: "a" } }, { id: "n-2", connectionDetails: { type: "Web", path: "b" } }];
  const { start } = setup(listHandlers({ "fabric/70": () => completed({ value: bare }) }));
  const asked = await start(goal(["fabric/71"], "delete the Archive connection"), { [connectionRef]: { from: "person", said: "delete the Archive connection", match: { displayName: "Archive" } } });
  assert.equal(asked.stop.reason, "no_match");
  assert.match(asked.questions[0].ask, /The list returns no displayName for any of its 2 records, so no record can be found by it there: this does not mean the name or value is wrong\./u);
  assert.deepEqual(asked.questions[0].facts.not_returned, ["displayName"]);
  assert.deepEqual(asked.questions[0].answer_forms.match, ["connectionDetails.path", "connectionDetails.type"]);
  assert.equal(asked.questions[0].facts.candidates.length, 2);
  const set = await start(goal(["fabric/71"], "delete every connection named Archive"), { [connectionRef]: { from: "person", said: "delete every connection named Archive", set: { where: { displayName: "Archive" } } } });
  assert.equal(set.stop.reason, "member_not_returned");
  assert.match(set.stop.detail, /returns no displayName in any of the 2 records read, so the condition on it could not be checked\. This does not mean that no record meets it\./u);
  assert.doesNotMatch(set.stop.detail, /satisfy/u);
  assert.deepEqual(set.stop.facts.members_not_returned, ["displayName"]);
  const held = setup(namedHandlers());
  const wrong = await held.start(goal(["fabric/71"], "delete the Nowhere connection"), { [connectionRef]: { from: "person", said: "delete the Nowhere connection", match: { displayName: "Nowhere" } } });
  assert.doesNotMatch(wrong.questions[0].ask, /The list returns no/u);
});

test("several fields in one answer must all match, a value that is only part of a field matches nothing, and a name still names a record", async () => {
  const narrowed = setup(namedHandlers());
  const both = await narrowed.start(goal(["fabric/71"], "delete the AzureBlobs connection named Archive"), { [connectionRef]: { from: "person", said: "the AzureBlobs connection named Archive", match: { "connectionDetails.type": "AzureBlobs", displayName: "archive" } } });
  assert.equal(both.status, "needs_confirmation");
  assert.deepEqual(both.steps.find((step) => step.step === connectionRef).names, ["Archive"]);
  const partial = setup(namedHandlers());
  const none = await partial.start(goal(["fabric/71"], "delete the Azure connection"), byType("Azure"));
  assert.equal(none.status, "needs_answer");
  assert.match(none.questions[0].ask, /^No record of \/v1\/connections \(fabric\/70\) has /u);
  assert.equal(none.questions[0].facts.candidates_are, "all_records");
  assert.equal(writes(partial.invoker, "fabric/71").length, 0);
  const byPath = setup(namedHandlers());
  const unnamed = await byPath.start(goal(["fabric/71"], "delete the connection to https://one.example/b"), { [connectionRef]: { from: "person", said: "the connection to https://one.example/b", match: { "connectionDetails.path": "https://one.example/b" } } });
  assert.equal(unnamed.status, "needs_confirmation");
  assert.deepEqual(unnamed.steps.find((step) => step.step === connectionRef).names, ["https://one.example/b"]);
  const byName = setup(namedHandlers());
  const named = await byName.start(goal(["fabric/71"], "delete the connection Site"), { [connectionRef]: { from: "person", said: "the connection Site", match: { displayName: "Site" } } });
  assert.equal(named.status, "needs_confirmation");
  assert.deepEqual(named.steps.find((step) => step.step === connectionRef).names, ["Site"]);
});

test("a question previews matching connections and gives all their distinguishing fields in one read", async () => {
  const crowd = Array.from({ length: runLimits.candidate_preview_size + 3 }, (_, index) => ({ id: `b-${index}`, displayName: null, connectionDetails: { type: "AzureBlobs", path: `https://one.example/${index}` } }));
  const { invoker, start, call } = setup(namedHandlers([...crowd, namedConnections[0]]));
  const asked = await start(goal(["fabric/71"], "delete the AzureBlobs connection"), byType("AzureBlobs"));
  assert.equal(asked.status, "needs_answer");
  const forms = asked.questions[0].facts;
  assert.equal(forms.candidates.length, runLimits.candidate_preview_size);
  assert.equal(forms.candidate_count, crowd.length);
  assert.equal(forms.candidates_cut_short, true);
  assert.match(asked.questions[0].ask, /choose any of them by name or ID/u);
  const full = await call({ run_id: asked.run_id, read: forms.read });
  assert.equal(full.total, crowd.length);
  assert.deepEqual(full.candidates.map((choice) => choice.id), crowd.map((row) => row.id));
  assert.equal(full.candidates.at(-1).name, crowd.at(-1).connectionDetails.path);
  assert.deepEqual(full.candidates.at(-1).show, { "connectionDetails.type": "AzureBlobs" });
  assert.equal(writes(invoker, "fabric/71").length, 0);
});

test("a set write stops for confirmation, is split at the element limit and runs once against the exact digest", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => completed(null) }));
  const pending = await start(goal(["fabric/3"], "move every report in ABC into Archive"), move);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(writes(invoker, "fabric/3").length, 0);
  const confirmation = pending.confirmation;
  assert.equal(confirmation.set.count, 3);
  assert.deepEqual(confirmation.set.targets.map((target) => target.name), ["Sales", "Costs", "Margins"]);
  assert.equal(confirmation.writes[0].requests, 2);
  assert.match(confirmation.separate_requests, /2 separate requests of at most 2/u);
  assert.ok(confirmation.stated.some((entry) => entry.said === "every report"));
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
  const pending = await start(goal(["power-bi/10", "power-bi/12"], "move every report from ABC to XYZ"), cloneDelete);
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

test("an uncertain write stops the run and is never resent", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => ({ status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } }) }));
  const pending = await start(goal(["fabric/3"], "move every report"), move);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "uncertain");
  assert.equal(writes(invoker, "fabric/3").length, 1);
  assert.match(done.items[0].notes[0], /never resent/u);
  assert.equal(done.items[1].outcomes.g1, "not_sent");
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  assert.equal(writes(invoker, "fabric/3").length, 1);
});

test("records a write cannot take are left out and shown by name in the confirmation", async () => {
  const { start } = setup(listHandlers({ "fabric/5": () => completed(null) }));
  const pending = await start(goal(["fabric/5"], "remove labels from everything in ABC"), { ...abc, "g1/body:items": { from: "person", said: "everything", set: "all" } });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, 3);
  assert.deepEqual(pending.confirmation.set.excluded, [{ says: 'Records left out because the operation accepts only records whose type is one of ["Report"]: Model. Why: Only reports are supported.', count: 1, names: ["Model"] }]);
  assert.deepEqual(pending.confirmation.writes[0].shown[0].body["body:items"], ["it-1", "it-2", "it-4"]);
});

test("an empty set stops and a large array selection completes in bounded requests", async () => {
  const empty = setup(listHandlers({ "fabric/3": () => completed(null) }));
  const none = await empty.start(goal(["fabric/3"], "move every lakehouse"), { ...move, "g1/body:items": { from: "person", said: "every lakehouse", set: { where: { type: "lakehouse" } } } });
  assert.equal(none.status, "stopped");
  assert.equal(none.stop.reason, "empty_set");
  assert.equal(writes(empty.invoker, "fabric/3").length, 0);
  const many = Array.from({ length: largeSet + 17 }, (_, index) => ({ id: `it-${index}`, displayName: `Item ${index}`, type: "Report" }));
  const large = setup(listHandlers({ "fabric/2": () => completed({ value: many }), "fabric/3": () => completed(null) }));
  const pending = await large.start(goal(["fabric/3"], "move every report"), move);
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
  const pending = await start(goal(["fabric/3"], "move everything in folder Q1"), { ...move, "g1/body:items": { from: "person", said: "everything in folder Q1", set: { where: { folderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.name), ["Sales", "Model", "Margins"]);
  assert.ok(invoker.sent.some((entry) => entry.id === "fabric/4"));
});

test("a write that depends on an earlier write's result is confirmed separately after the earlier one completes", async () => {
  const { invoker, start, call } = setup({ "fabric/20": () => completed({ id: "ws-new" }), "fabric/21": () => completed(null) });
  const first = await start(goal(["fabric/20", "fabric/21"], "create workspace Lab and describe it"), { "g1/body:displayName": { from: "person", said: "create workspace Lab", value: "Lab" } });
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

test("a miss previews real choices and lets the person see all of them in one call", async () => {
  const many = Array.from({ length: 25 }, (_, index) => ({ id: `ws-${index}`, displayName: `Workspace ${index}` }));
  const { start, call } = setup(listHandlers({ "fabric/1": () => completed({ value: many }) }));
  const missing = await start(goal(["fabric/2"], "what is in workspace Nope"), { "g1/path_parameters:workspaceId": { from: "person", said: "workspace Nope", match: { displayName: "Nope" } } });
  const question = missing.questions[0];
  assert.equal(question.facts.candidates.length, runLimits.candidate_preview_size);
  assert.equal(question.answer_forms.token, true);
  assert.equal(question.facts.records_read, many.length);
  assert.equal(question.facts.candidate_count, 25);
  const all = await call({ run_id: missing.run_id, read: { choices: true } });
  assert.deepEqual(all.candidates.map((row) => row.id), many.map((row) => row.id));
  const page = await call({ run_id: missing.run_id, read: { step: "g1/path_parameters:workspaceId", offset: 20, limit: 10 } });
  assert.equal(page.total, many.length);
  assert.deepEqual(page.records.map((record) => record.id), many.slice(20).map((record) => record.id));
});

const stages = { "fabric/46": () => completed({ value: [{ id: 0, displayName: "Dev stage" }] }) };
const devStage = { "g1/path_parameters:stageId": { from: "person", said: "the Dev stage", match: { displayName: "Dev stage" } } };

test("a long-running read pauses, keeps its request and continue follows it without sending it again", async () => {
  const { invoker, start, call } = setup({
    ...stages,
    "fabric/45": (_values, _count, entry) => ({ status: "in_progress", sent: true, http_status: 202, continuation: { composed: entry, status: 202, operation_id: "op-1" } }),
    resume: () => completed({ ok: true }, { result: { response: { ok: true } } }),
  });
  const paused = await start(goal(["fabric/45"], "show the Dev stage"), devStage);
  assert.equal(paused.status, "paused");
  assert.equal(paused.stop.reason, "in_progress");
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
  const paused = await start(goal(["fabric/45"], "show the Dev stage"), devStage);
  assert.equal(paused.status, "paused");
  const done = await call({ run_id: paused.run_id, continue: true });
  assert.equal(done.status, "completed");
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/45").length, 2);
});

test("a write left in progress with nothing to follow stops and is never sent again", async () => {
  const { invoker, start, call } = setup({ "fabric/20": () => ({ status: "in_progress", sent: true, http_status: 202 }) });
  const pending = await start(goal(["fabric/20"], "create workspace Lab"), { "g1/body:displayName": { from: "person", said: "workspace Lab", value: "Lab" } });
  const stopped = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(stopped.status, "stopped");
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  assert.equal(writes(invoker, "fabric/20").length, 1);
});

test("a whole object one step returns is carried into the next step's request body", async () => {
  const definition = { format: "TMDL", parts: [{ path: "model.tmdl", payload: "eA==", payloadType: "InlineBase64" }, { path: ".platform", payload: "eQ==", payloadType: "InlineBase64" }] };
  const { invoker, start, call } = setup({ "fabric/60": () => completed({ definition }), "fabric/61": () => completed({ id: "thing-new" }) });
  const pending = await start(goal(["fabric/60", "fabric/61"], "copy the thing as Lab"), { "g2/body:displayName": { from: "person", said: "as Lab", value: "Lab" } });
  assert.equal(pending.status, "needs_confirmation");
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/61")[0].values, { "body:displayName": "Lab", "body:definition.format": "TMDL", "body:definition.parts": definition.parts });
});

test("a long-running write pauses and continue follows it without resending", async () => {
  const continuation = { composed: { plane: "fabric", id: "20" }, status: 202, operation_id: "op-1" };
  const { invoker, start, call } = setup({ "fabric/20": () => ({ status: "in_progress", sent: true, http_status: 202, continuation }), resume: () => completed({ id: "ws-new" }) });
  const pending = await start(goal(["fabric/20"], "create workspace Lab"), { "g1/body:displayName": { from: "person", said: "workspace Lab", value: "Lab" } });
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
  const pending = await tracked.start(goal(["power-bi/30", "power-bi/31"], "scan and wait"), { "g1/body:label": { from: "person", said: "label nightly", value: "nightly" } });
  const done = await tracked.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(tracked.invoker.sent.filter((entry) => entry.id === "power-bi/31").map((entry) => entry.values["path:scanId"]), ["scan-1", "scan-1"]);
  const odd = setup({ "power-bi/30": () => ({ status: "accepted", sent: true, http_status: 202, body: { id: "scan-2" } }), "power-bi/31": () => completed({ status: "Weird" }) });
  const second = await odd.start(goal(["power-bi/30", "power-bi/31"], "scan and wait"), { "g1/body:label": { from: "person", said: "label nightly", value: "nightly" } });
  const stopped = await odd.call({ run_id: second.run_id, confirm: second.confirmation.digest });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "state_undetermined");
  assert.match(stopped.stop.detail, /"Weird".*cannot be determined/u);
});

test("a run belongs to the account that started it and a changed or open plan is refused", async () => {
  const { start, call, runner } = setup(listHandlers());
  const result = await start(goal(["fabric/2"], "list ABC"), abc);
  await assert.rejects(call({ run_id: result.run_id, read: { items: true } }, otherContext), { code: "run_unknown" });
  await assert.rejects(runner.handle({ plan_sha256: "0".repeat(64), goal: goal(["fabric/2"], "list ABC"), answers: abc }, context, signal), { code: "plan_changed" });
  const open = await buildPlan(planningCorpus(), parsePlanRequest({ goal: goal(["fabric/3"], "move") }));
  await assert.rejects(runner.handle({ plan_sha256: open.plan_sha256, goal: goal(["fabric/3"], "move") }, context, signal), { code: "plan_not_runnable" });
  await assert.rejects(call({ run_id: result.run_id, confirm: "0".repeat(64), continue: true }), { code: "run_request_invalid" });
});

test("a job tracked by a separate state read is polled on the producer's own resources before its result is read", async () => {
  const states = ["Running", "Succeeded"];
  const { invoker, start, call } = setup(listHandlers({
    "power-bi/32": () => ({ status: "accepted", sent: true, http_status: 202, body: { id: "exp-1" } }),
    "power-bi/33": () => completed({ status: states.shift() }),
    "power-bi/34": () => completed({ file: "bytes" }),
  }));
  const pending = await start(goal(["power-bi/32", "power-bi/34"], "export report Sales from ABC and fetch the file"), {
    "g2/path_parameters:groupId": { from: "person", said: "from ABC", match: { name: "ABC" } },
    "g2/path_parameters:reportId": { from: "person", said: "report Sales", match: { name: "Sales" } },
  });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.writes.map((entry) => entry.step), ["g1"]);
  assert.equal(pending.confirmation.writes[0].shown[0].body["path:reportId"], "r-1");
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done));
  const polls = invoker.sent.filter((entry) => entry.id === "power-bi/33");
  assert.equal(polls.length, 2);
  assert.deepEqual(polls[0].values, { "path:groupId": "g-abc", "path:reportId": "r-1", "path:exportId": "exp-1" });
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/34").map((entry) => entry.values["path:exportId"]), ["exp-1"]);
});

test("an uncertain write is remembered beyond its run, so a new run of the same request stops instead of sending it", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => ({ status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } }) }));
  const first = await start(goal(["fabric/3"], "move every report"), move);
  await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(writes(invoker, "fabric/3").length, 1);
  const again = await start(goal(["fabric/3"], "move every report"), move);
  assert.equal(again.status, "stopped");
  assert.equal(again.stop.reason, "uncertain_earlier");
  assert.match(again.stop.detail, /Read the current state/u);
  assert.equal(again.confirmation, undefined);
  assert.equal(writes(invoker, "fabric/3").length, 1);
});

test("an identity condition given as an id is compared with each record without reading its resource list, and an id no record holds gives an empty set naming the ids seen", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/3": () => completed(null) }));
  const found = await start(goal(["fabric/3"], "move everything in folder f-2"), { ...move, "g1/body:items": { from: "person", said: "everything in folder f-2", set: { where: { folderId: "f-2" } } } });
  assert.deepEqual(found.confirmation.set.targets.map((target) => target.name), ["Costs"]);
  assert.equal(found.steps.some((step) => step.step === "g1/body:items/where:folderId"), false);
  const missing = await start(goal(["fabric/3"], "move everything in folder f-9"), { ...move, "g1/body:items": { from: "person", said: "everything in folder f-9", set: { where: { folderId: "f-9" } } } });
  assert.equal(missing.status, "stopped");
  assert.equal(missing.stop.reason, "empty_set");
  assert.match(missing.stop.detail, /f-1/u);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("candidates with the same name show their identity and the member that tells them apart", async () => {
  const twins = [{ id: "l-1", displayName: "Lake", type: "Lakehouse" }, { id: "l-2", displayName: "Lake", type: "SemanticModel" }, { id: "l-3", displayName: "Other", type: "Lakehouse" }];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: twins }) }));
  const asked = await start(goal(["fabric/24"], "describe the Lake item in workspace ABC"), { ...abc, "g1/path_parameters:itemId": { from: "person", said: "the Lake item", match: { displayName: "Lake" } } });
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked));
  assert.deepEqual(asked.questions[0].facts.candidates.map((candidate) => candidate.show), [{ type: "Lakehouse" }, { type: "SemanticModel" }]);
  assert.deepEqual(asked.questions[0].facts.candidates.map((candidate) => candidate.id), ["l-1", "l-2"]);
});

test("a record named with its type in the person's word is found through the name the corpus gives that type, and a word that is no type matches nothing", async () => {
  const twins = [{ id: "l-1", displayName: "Lake", type: "Lakehouse" }, { id: "l-2", displayName: "Lake", type: "SemanticModel" }, { id: "l-3", displayName: "Other", type: "Lakehouse" }];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: twins }) }));
  for (const word of ["dataset", "Power BI semantic model", "semantic model"]) {
    const found = await start(goal(["fabric/24"], `describe the ${word} named Lake in workspace ABC`), { ...abc, "g1/path_parameters:itemId": { from: "person", said: `the ${word} named Lake`, match: { displayName: "Lake", type: word } } });
    assert.equal(found.status, "needs_confirmation", `${word}: ${JSON.stringify(found.stop ?? found.questions)}`);
    assert.deepEqual(found.confirmation.targets.filter((target) => target.for === "g1/path_parameters:itemId").map((target) => target.id), ["l-2"], word);
  }
  const none = await start(goal(["fabric/24"], "describe the spreadsheet named Lake in workspace ABC"), { ...abc, "g1/path_parameters:itemId": { from: "person", said: "the spreadsheet named Lake", match: { displayName: "Lake", type: "spreadsheet" } } });
  assert.equal(none.status, "needs_answer");
});

test("a name that stands for a numeric identity through meanings selects that record", async () => {
  const { invoker, start } = setup({ "fabric/46": () => completed({ value: [{ id: 0, displayName: "Dev stage" }, { id: 1, displayName: "QA stage" }, { id: 2, displayName: "Prod stage" }] }), "fabric/45": () => completed({ ok: true }, { result: { response: { ok: true } } }) });
  const result = await start(goal(["fabric/45"], "show the Test stage"), { "g1/path_parameters:stageId": { from: "person", said: "the Test stage", match: { displayName: "Test" } } });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(invoker.sent.find((entry) => entry.id === "fabric/45").values["path:stageId"], 1);
});

test("a per-record condition resolved on a list that was not read to its end stops rather than dropping the record", async () => {
  const { invoker, start } = setup({
    "fabric/47": () => completed({ value: [{ id: "a-1", displayName: "One", workspaceId: "ws-abc", folderId: "f-1" }] }),
    "fabric/48": () => completed({ value: [{ id: "f-2", displayName: "Archive" }], next: "more" }),
    "fabric/49": () => completed(null),
  });
  const result = await start(goal(["fabric/49"], "tag everything in folder Q1"), { "g1/body:items": { from: "person", said: "everything in folder Q1", set: { where: { folderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(result.status, "stopped");
  assert.equal(result.stop.reason, "list_incomplete");
  assert.deepEqual(invoker.sent.find((entry) => entry.id === "fabric/48").values, { "path:workspaceId": "ws-abc" });
  assert.equal(writes(invoker, "fabric/49").length, 0);
});

test("named elements are split at the per-request limit like a set and held to the element requirements", async () => {
  const limited = setup(listHandlers({ "fabric/3": () => completed(null) }));
  const tooMany = await limited.start(goal(["fabric/3"], "move Sales, Costs and Margins"), { ...abc, "g1/body:items": { from: "person", said: "move Sales, Costs and Margins", each: ["Sales", "Costs", "Margins"].map((name) => ({ from: "person", said: `move ${name}`, match: { displayName: name } })) } });
  assert.equal(tooMany.status, "needs_confirmation");
  assert.equal(tooMany.confirmation.writes[0].requests, 2);
  assert.match(tooMany.confirmation.separate_requests, /2 separate requests of at most 2/u);
  const split = await limited.call({ run_id: tooMany.run_id, confirm: tooMany.confirmation.digest });
  assert.equal(split.status, "completed");
  assert.deepEqual(writes(limited.invoker, "fabric/3").map((entry) => entry.values["body:items"]), [["it-1", "it-2"], ["it-4"]]);
  const required = setup(listHandlers({ "fabric/5": () => completed(null) }));
  const wrong = await required.start(goal(["fabric/5"], "remove labels from Model"), { ...abc, "g1/body:items": { from: "person", said: "from Model", each: [{ from: "person", said: "Model", match: { displayName: "Model" } }] } });
  assert.equal(wrong.status, "stopped");
  assert.equal(wrong.stop.reason, "element_requirement");
  assert.match(wrong.stop.detail, /Model/u);
  assert.equal(writes(required.invoker, "fabric/5").length, 0);
});

test("a value copied from the selected record must be one the consumer allows, and array elements are built per record", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/50": () => completed(null) }));
  const allowed = await start(goal(["fabric/50"], "type Sales"), { ...abc, "g1/body:items[].id": { from: "person", said: "Sales", each: [{ from: "person", said: "Sales", match: { displayName: "Sales" } }] } });
  assert.equal(allowed.status, "needs_confirmation");
  assert.deepEqual(allowed.confirmation.writes[0].shown[0].body["body:items"], [{ id: "it-1", type: "Report" }]);
  const refused = await start(goal(["fabric/50"], "type Model"), { ...abc, "g1/body:items[].id": { from: "person", said: "Model", each: [{ from: "person", said: "Model", match: { displayName: "Model" } }] } });
  assert.equal(refused.status, "stopped");
  assert.equal(refused.stop.reason, "not_allowed_copy");
  assert.equal(writes(invoker, "fabric/50").length, 0);
});

test("a read goal with more than one list is read as one call, not as a guessed list", async () => {
  const { start } = setup({ "fabric/51": () => completed({ value: [], other: [] }, { result: { response: { value: [] } } }) });
  const result = await start(goal(["fabric/51"], "read it"), {});
  assert.equal(result.status, "completed");
  assert.deepEqual(result.result, { response: { value: [] } });
});

test("a set cannot be split when the inputs sharing its limit already fill a request", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/52": () => completed(null) }));
  const result = await start(goal(["fabric/52"], "move every report plus Sales and Costs"), {
    ...abc,
    "g1/body:items": { from: "person", said: "every report", set: { where: { type: "report" } } },
    "g1/body:others": { from: "person", said: "plus Sales and Costs", each: [{ from: "person", said: "Sales", match: { displayName: "Sales" } }, { from: "person", said: "Costs", match: { displayName: "Costs" } }] },
  });
  assert.equal(result.status, "stopped");
  assert.equal(result.stop.reason, "element_limit");
  assert.equal(writes(invoker, "fabric/52").length, 0);
});

test("every answer the person gave is shown with their words in a run's response, read-only runs included", async () => {
  const { start } = setup(listHandlers());
  const result = await start(goal(["fabric/2"], "what is in workspace ABC"), abc);
  assert.deepEqual(result.stated, [{ ref: "g1/path_parameters:workspaceId", said: "workspace ABC", binding: { kind: "select", step: "g1/path_parameters:workspaceId", match: { "response:value[].displayName": "ABC" } } }]);
});

test("a handed-over identity is used on the producer's own workspace in the dependent write", async () => {
  const { start, call } = setup(listHandlers({ "fabric/23": () => completed({ id: "it-new" }), "fabric/24": () => completed(null) }));
  const first = await start(goal(["fabric/23", "fabric/24"], "create Lab in ABC and describe it"), { "g1/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } }, "g1/body:displayName": { from: "person", said: "called Lab", value: "Lab" } });
  const second = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(second.status, "needs_confirmation");
  assert.deepEqual(second.confirmation.writes[0].shown[0].body, { "path:workspaceId": "ws-abc", "path:itemId": "it-new" });
});

test("an accepted producer run on its own ends completed with the write stated as accepted, names where its result is fetched and hands back a token for it", async () => {
  const { start, call } = setup(listHandlers({ "power-bi/32": () => ({ status: "accepted", sent: true, http_status: 202, body: { id: "exp-9" } }) }));
  const pending = await start(goal(["power-bi/32"], "export report Sales from ABC"), { "g1/path_parameters:groupId": { from: "person", said: "from ABC", match: { name: "ABC" } }, "g1/path_parameters:reportId": { from: "person", said: "report Sales", match: { name: "Sales" } } });
  const stopped = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(stopped.status, "completed");
  assert.equal(stopped.stop, undefined);
  assert.equal(stopped.outcome.outcomes.g1, "accepted");
  assert.match(stopped.outcome.notes[0], /cannot see when it finishes/u);
  assert.equal(stopped.follow_ups[0].result_operation, "power-bi/34");
  assert.match(stopped.follow_ups[0].instruction, /each record's own result_read.* is on the step's page/u);
  assert.ok(typeof stopped.outcome.handle_tokens["power-bi/34/path_parameters:exportId"] === "string");
});

const connected = [
  { id: "c-1", displayName: "Exact", type: "Report", connectionDetails: { type: "SQL" }, configuredBy: "kelly@example.com" },
  { id: "c-2", displayName: "Spaced", type: "Report", connectionDetails: { type: " sql " }, configuredBy: "KELLY@EXAMPLE.COM" },
  { id: "c-3", displayName: "Longer", type: "Report", connectionDetails: { type: "SQL Server" }, configuredBy: "ann@example.com" },
  { id: "c-4", displayName: "NullParent", type: "Report", connectionDetails: null },
  { id: "c-5", displayName: "Absent", type: "Report" },
  { id: "c-6", displayName: "Array", type: "Report", connectionDetails: [{ type: "SQL" }] },
  { id: "c-7", displayName: "NullValue", type: "Report", connectionDetails: { type: null }, configuredBy: null },
];

function byCondition(said, where) {
  return { ...abc, "g1/body:items": { from: "person", said, set: { where } } };
}

test("a nested value condition selects whole values ignoring case and outer spaces, and skips absent, null and array members", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: connected }) }));
  const said = "move every item whose connection type is sql";
  const pending = await start(goal(["fabric/3"], said), byCondition(said, { "connectionDetails.type": "sql" }));
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets, [{ name: "Exact", id: "c-1", show: { "connectionDetails.type": "SQL", type: "Report" } }, { name: "Spaced", id: "c-2", show: { "connectionDetails.type": " sql ", type: "Report" } }]);
  assert.deepEqual(pending.confirmation.set.conditions_read_as, ['connectionDetails.type equals "sql" as a whole text, ignoring case and outer spaces; a part of a text does not match. A record without it is not selected.']);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("a top-level value condition on a field that is not a name selects by whole value ignoring case", async () => {
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: connected }) }));
  const said = "move every item configured by Kelly@Example.com";
  const pending = await start(goal(["fabric/3"], said), byCondition(said, { configuredBy: "Kelly@Example.com" }));
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.name), ["Exact", "Spaced"]);
});

test("a value condition that matches no record stops with an empty set and sends nothing", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: connected }) }));
  const said = "move every item whose connection type is Oracle";
  const stopped = await start(goal(["fabric/3"], said), byCondition(said, { "connectionDetails.type": "Oracle" }));
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "empty_set");
  const selection = stopped.steps.find((step) => step.step === "g1/body:items");
  assert.equal(selection.records_read, connected.length);
  assert.equal(selection.list_complete, true);
  assert.equal(selection.selected, 0);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("a record without a name is named by its first match_on value with one, else by its ID", () => {
  const source = { records: "response:value[]", name: "response:value[].displayName", identity: "response:value[].id", match_on: ["response:value[].displayName", "response:value[].connectionDetails.path"] };
  assert.equal(recordName({ id: "c-1", displayName: "Sales" }, source), "Sales");
  assert.equal(recordName({ id: "c-2", displayName: null, connectionDetails: { path: "C:\\Data" } }, source), "C:\\Data");
  assert.equal(recordName({ id: "c-3", displayName: "", connectionDetails: {} }, source), "c-3");
});

test("a run starts only from the goal and answers that produce the stated plan digest", async () => {
  const { runner } = setup(listHandlers());
  const plan = await buildPlan(planningCorpus(), parsePlanRequest({ goal: goal(["fabric/2"], "list ABC"), answers: abc }));
  await assert.rejects(runner.handle({ plan_sha256: plan.plan_sha256 }, context, signal), { code: "run_request_invalid" });
  const started = await runner.handle({ plan_sha256: plan.plan_sha256, goal: goal(["fabric/2"], "list ABC"), answers: abc }, context, signal);
  assert.equal(started.status, "completed");
  const run = tools.tools.find((tool) => tool.name === "operation_run");
  assert.match(run.description, /Plans are not stored/u);
});

test("a read goal whose list read fails records its outcome and stops with the read's reason", async () => {
  const refusedRead = { status: "failed", sent: true, http_status: 200, error: { code: "api_response_invalid", reason: "The service returned an empty body where a page of records was expected." } };
  const { start, call } = setup(listHandlers({ "fabric/2": () => refusedRead }));
  const stopped = await start(goal(["fabric/2"], "what is in workspace ABC"), abc);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "failed");
  assert.match(stopped.stop.detail, /empty body/u);
  const items = await call({ run_id: stopped.run_id, read: { items: true } });
  assert.deepEqual(items.items.map((item) => item.outcomes.g1), ["failed"]);
  assert.equal(items.items[0].errors[0].http_status, 200);
});

test("an unreadable page is read again up to the configured bound, and only then stops the run", async () => {
  const unreadablePage = { status: "failed", sent: true, http_status: 200, error: { code: "api_response_invalid", body_unreadable: true, reason: "empty" } };
  const bound = runLimits.unreadable_read_retries;
  let calls = 0;
  const recovering = setup(listHandlers({ "fabric/2": () => (calls += 1) <= bound ? unreadablePage : completed({ value: items }) }));
  const recovered = await recovering.start(goal(["fabric/2"], "what is in workspace ABC"), abc);
  assert.equal(recovered.status, "completed");
  assert.equal(recovering.invoker.sent.filter((entry) => entry.id === "fabric/2").length, bound + 1);
  const failing = setup(listHandlers({ "fabric/2": () => unreadablePage }));
  const stopped = await failing.start(goal(["fabric/2"], "what is in workspace ABC"), abc);
  assert.equal(stopped.status, "stopped");
  assert.equal(failing.invoker.sent.filter((entry) => entry.id === "fabric/2").length, bound + 1);
});

test("a run returns only the selected fields of a read goal's records", async () => {
  const { start, call } = setup(listHandlers());
  const select = ["response:value[].id", "response:value[].displayName"];
  const result = await start(goal(["fabric/2"], "what is in workspace ABC"), abc, { select });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.result.records, items.map((item) => ({ id: item.id, displayName: item.displayName })));
  const held = await call({ run_id: result.run_id, read: { step: "g1", limit: 2 } });
  assert.deepEqual(held.records, items.slice(0, 2).map((item) => ({ id: item.id, displayName: item.displayName })));
  const all = await start(goal(["fabric/2"], "what is in workspace ABC"), abc);
  assert.deepEqual(all.result.records, items);
});

test("a record with no name and no match_on value is named by the field the set was selected by", () => {
  const assignments = { records: "response:value[]", name: null, identity: "response:value[].id", match_on: [] };
  const record = { id: "ra-1", role: "Admin", principal: { displayName: "Kelly Smith" } };
  assert.equal(recordName(record, assignments), "ra-1");
  assert.equal(recordName(record, assignments, ["response:value[].principal.displayName"]), "Kelly Smith");
  assert.equal(recordName({ id: "ra-2", principal: {} }, assignments, ["response:value[].principal.displayName"]), "ra-2");
});

const tagged = [
  { id: "t-1", displayName: "Budget", type: "Report", tags: [{ id: "tag-fin", displayName: "Finance" }, { id: "tag-oth", displayName: "Other" }], users: [{ identifier: "ann@example.com", accessRight: "Viewer" }, { identifier: "bob@example.com", accessRight: "Owner" }] },
  { id: "t-2", displayName: "Roster", type: "Report", tags: [{ id: "tag-oth", displayName: "Other" }], users: [{ identifier: "ann@example.com", accessRight: "Owner" }] },
  { id: "t-3", displayName: "Empty", type: "Report", tags: [], users: [] },
  { id: "t-4", displayName: "Absent", type: "Report" },
  { id: "t-5", displayName: "Upper", type: "Report", tags: [{ id: "tag-fin-2", displayName: " FINANCE " }] },
  { id: "t-6", displayName: "Partial", type: "Report", tags: [{ id: "tag-team", displayName: "Finance team" }] },
  { id: "t-7", displayName: "Nulls", type: "Report", tags: null },
  { id: "t-8", displayName: "NotArray", type: "Report", tags: { id: "tag-fin", displayName: "Finance" } },
];

test("a set condition on a member inside an array selects every record where any element matches, ignoring case, and no record with an empty or absent array", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }) }));
  const said = "move every item tagged finance";
  const pending = await start(goal(["fabric/3"], said), byCondition(said, { "tags[].displayName": "finance" }));
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets.map((target) => [target.name, target.id]), [["Budget", "t-1"], ["Upper", "t-5"]]);
  assert.match(pending.confirmation.set.conditions_read_as[0], /^at least one element of tags\[\]\.displayName equals "finance" as a whole text/u);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("a value no element holds, or only part of an element's value, gives an empty set that names the values seen inside the array and sends nothing", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }) }));
  const said = "move every item tagged Fin";
  const stopped = await start(goal(["fabric/3"], said), byCondition(said, { "tags[].displayName": "Fin" }));
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "empty_set");
  assert.match(stopped.stop.detail, /Finance team/u);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("a fixed-value condition inside an array matches any element exactly", async () => {
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }) }));
  const said = "move every item where someone is Owner";
  const pending = await start(goal(["fabric/3"], said), byCondition(said, { "users[].accessRight": "Owner" }));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["t-1", "t-2"]);
});

test("a condition through two array levels matches when any inner element of any outer element matches", async () => {
  const subscribed = [
    { id: "s-1", displayName: "Two", subscriptions: [{ title: "A", users: [{ identifier: "bob@example.com" }] }, { title: "B", users: [{ identifier: "Ann@Example.com" }] }] },
    { id: "s-2", displayName: "NoUsers", subscriptions: [{ title: "C", users: [] }] },
    { id: "s-3", displayName: "AbsentUsers", subscriptions: [{ title: "D" }] },
    { id: "s-4", displayName: "Other", subscriptions: [{ title: "E", users: [{ identifier: "carl@example.com" }] }] },
  ];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: subscribed }) }));
  const said = "move every item ann@example.com is subscribed to";
  const pending = await start(goal(["fabric/3"], said), byCondition(said, { "subscriptions[].users[].identifier": "ann@example.com" }));
  assert.deepEqual(pending.confirmation.set.targets, [{ name: "Two", id: "s-1" }]);
});

test("an identity condition inside an array resolves the name through its list, and a misspelt name asks before anything is written", async () => {
  const tags = [{ id: "tag-fin", displayName: "Finance" }, { id: "tag-oth", displayName: "Other" }];
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }), "fabric/94": () => completed({ value: tags }) }));
  const said = "move every item tagged Finance";
  const pending = await start(goal(["fabric/3"], said), byCondition(said, { "tags[].id": { match: { displayName: "Finance" } } }));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["t-1"]);
  const typo = "move every item tagged Finanse";
  const asked = await start(goal(["fabric/3"], typo), byCondition(typo, { "tags[].id": { match: { displayName: "Finanse" } } }));
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked));
  assert.equal(asked.questions[0].ref, "g1/body:items/where:tags[].id");
  assert.match(JSON.stringify(asked.questions[0]), /Finance/u);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("an identity condition inside an array that is resolved for each record keeps a record when any element names the resolved record", async () => {
  const { invoker, start } = setup({
    "fabric/47": () => completed({ value: [
      { id: "a-1", displayName: "One", workspaceId: "ws-abc", shortcuts: [{ folderId: "f-2" }, { folderId: "f-1" }] },
      { id: "a-2", displayName: "Two", workspaceId: "ws-abc", shortcuts: [{ folderId: "f-2" }] },
      { id: "a-3", displayName: "Three", workspaceId: "ws-abc" },
    ] }),
    "fabric/4": () => completed({ value: [{ id: "f-1", displayName: "Q1" }, { id: "f-2", displayName: "Archive" }] }),
    "fabric/49": () => completed(null),
  });
  const result = await start(goal(["fabric/49"], "tag everything with a shortcut in folder Q1"), { "g1/body:items": { from: "person", said: "everything with a shortcut in folder Q1", set: { where: { "shortcuts[].folderId": { match: { displayName: "Q1" } } } } } });
  assert.equal(result.status, "needs_confirmation", JSON.stringify(result));
  assert.deepEqual(result.confirmation.set.targets.map((target) => target.id), ["a-1"]);
  assert.equal(writes(invoker, "fabric/49").length, 0);
});

test("a per-record identity condition does not keep a record without the member when the resolved record has no identity", async () => {
  const { start } = setup({
    "fabric/47": () => completed({ value: [{ id: "a-1", displayName: "One", workspaceId: "ws-abc" }, { id: "a-2", displayName: "Two", workspaceId: "ws-abc", homeFolderId: "f-1" }] }),
    "fabric/4": () => completed({ value: [{ displayName: "Q1" }] }),
    "fabric/49": () => completed(null),
  });
  const result = await start(goal(["fabric/49"], "tag everything whose home folder is Q1"), { "g1/body:items": { from: "person", said: "everything whose home folder is Q1", set: { where: { homeFolderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(result.status, "stopped", JSON.stringify(result));
  assert.equal(result.stop.reason, "empty_set");
});

test("a per-record identity condition is resolved in the scope each record names, and no list is read for a record without the member", async () => {
  const folders = { "ws-abc": [{ id: "f-1", displayName: "Q1" }], "ws-xyz": [{ id: "x-1", displayName: "Q1" }, { id: "x-2", displayName: "Archive" }] };
  const { invoker, start } = setup({
    "fabric/47": () => completed({ value: [
      { id: "a-1", displayName: "One", workspaceId: "ws-abc", homeFolderId: "f-1" },
      { id: "a-2", displayName: "Two", workspaceId: "ws-xyz", homeFolderId: "x-1" },
      { id: "a-3", displayName: "Three", workspaceId: "ws-xyz", homeFolderId: "x-2" },
      { id: "a-4", displayName: "Four" },
    ] }),
    "fabric/4": (values) => completed({ value: folders[values["path:workspaceId"]] }),
    "fabric/49": () => completed(null),
  });
  const result = await start(goal(["fabric/49"], "tag everything whose home folder is Q1"), { "g1/body:items": { from: "person", said: "everything whose home folder is Q1", set: { where: { homeFolderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(result.status, "needs_confirmation", JSON.stringify(result));
  assert.deepEqual(result.confirmation.set.targets.map((target) => target.id), ["a-1", "a-2"]);
  assert.deepEqual(writes(invoker, "fabric/4").map((entry) => entry.values["path:workspaceId"]), ["ws-abc", "ws-xyz"]);
});

test("several conditions inside one array must be met by one element: ann as Owner does not select a record where ann is Viewer and someone else is Owner", async () => {
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }) }));
  const said = "move every item where ann@example.com is Owner";
  const pending = await start(goal(["fabric/3"], said), byCondition(said, { "users[].identifier": "ann@example.com", "users[].accessRight": "Owner" }));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["t-2"]);
});

test("conditions through nested arrays share the outer element, and conditions on the same inner array share the inner element", async () => {
  const records = [
    { id: "n-1", displayName: "Split", subscriptions: [{ title: "Weekly", users: [{ identifier: "bob@example.com", role: "Owner" }] }, { title: "Daily", users: [{ identifier: "ann@example.com", role: "Owner" }] }] },
    { id: "n-2", displayName: "Same", subscriptions: [{ title: "Daily" }, { title: "Weekly", users: [{ identifier: "bob@example.com", role: "Owner" }, { identifier: "ann@example.com", role: "Owner" }] }] },
    { id: "n-3", displayName: "Crossed", subscriptions: [{ title: "Weekly", users: [{ identifier: "ann@example.com", role: "Viewer" }, { identifier: "bob@example.com", role: "Owner" }] }] },
  ];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: records }) }));
  const said = "move every item whose Weekly subscription has ann@example.com as Owner";
  const pending = await start(goal(["fabric/3"], said), byCondition(said, { "subscriptions[].title": "Weekly", "subscriptions[].users[].identifier": "ann@example.com", "subscriptions[].users[].role": "Owner" }));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["n-2"]);
});

test("a condition on an array of single values matches any element, and conditions on different arrays combine independently", async () => {
  const records = [
    { id: "a-1", displayName: "Both", admins: ["Bob@Example.com", "carl@example.com"], tags: [{ id: "tag-fin", displayName: "Finance" }] },
    { id: "a-2", displayName: "AdminOnly", admins: ["bob@example.com"], tags: [] },
    { id: "a-3", displayName: "Empty", admins: [], tags: [{ id: "tag-fin", displayName: "Finance" }] },
    { id: "a-4", displayName: "NotArray", admins: "bob@example.com", tags: [{ id: "tag-fin", displayName: "Finance" }] },
  ];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: records }) }));
  const said = "move every item tagged Finance that bob@example.com administers";
  const pending = await start(goal(["fabric/3"], said), byCondition(said, { "admins[]": "bob@example.com", "tags[].displayName": "Finance" }));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["a-1"]);
});

const used = (id, displayName, lastCredentialUsedDateTime, extra = {}) => ({ id, displayName, connectionRecency: { lastCredentialUsedDateTime }, ...extra });
const dated = [
  used("d-1", "Old", "2025-06-30T10:00:00Z", { usageCount: 1 }),
  used("d-2", "Eve", "2025-12-31T23:59:59.999Z", { usageCount: "12" }),
  used("d-3", "Day", "2026-01-01T00:00:00Z", { usageCount: 3 }),
  used("d-4", "Late", "2026-01-01T23:59:59Z", { usageCount: 4.5 }),
  used("d-5", "Next", "2026-01-02T00:00:00Z", { usageCount: null }),
  used("d-6", "Never", null, { usageCount: 0 }),
  { id: "d-7", displayName: "Bare" },
  used("d-8", "Odd", "last winter", { usageCount: "many" }),
  used("d-9", "Local", "2025-12-31T23:30:00", { usageCount: -2 }),
  used("d-10", "Offset", "2026-01-01T01:00:00+02:00", { usageCount: 7, bindings: [{ boundDateTime: "2024-05-01T00:00:00Z" }, { boundDateTime: "2026-03-01T00:00:00Z" }] }),
];

async function chosen(where, said = "every connection not used since January") {
  const { invoker, start } = setup(connectionHandlers({ "fabric/70": () => completed({ value: dated }) }));
  const pending = await start(goal(["fabric/71"], "delete every connection not used since January"), { "g1/path_parameters:connectionId": { from: "person", said, set: { where } } });
  return { pending, invoker, names: pending.confirmation?.set.targets.map((target) => target.name) };
}

const lastUsed = "connectionRecency.lastCredentialUsedDateTime";

test("a date bound selects only records before or after it, compared as instants, and never a record with no readable value", async () => {
  const before = await chosen({ [lastUsed]: { before: "2026-01-01" } });
  assert.equal(before.pending.status, "needs_confirmation");
  assert.deepEqual(before.names, ["Old", "Eve", "Local", "Offset"]);
  assert.equal(writes(before.invoker, "fabric/71").length, 0);
  assert.deepEqual(before.invoker.sent.map((entry) => entry.id), ["fabric/70"]);
  assert.deepEqual(before.invoker.sent[0].values, {});
  const stated = before.pending.confirmation.stated.find((entry) => entry.ref === "g1/path_parameters:connectionId");
  assert.equal(stated.said, "every connection not used since January");
  assert.deepEqual(stated.binding.where[0].tests, [{ operator: "before", operand: "2026-01-01" }]);
  assert.deepEqual((await chosen({ [lastUsed]: { after: "2026-01-01" } })).names, ["Next"]);
  assert.deepEqual((await chosen({ [lastUsed]: { after: "2026-01-01T00:00:00Z" } })).names, ["Late", "Next"]);
  assert.deepEqual((await chosen({ [lastUsed]: { before: "2026-01-01T00:00:00+02:00" } })).names, ["Old"]);
  assert.deepEqual((await chosen({ [lastUsed]: { after: "2025-12-30", before: "2026-01-02" } })).names, ["Eve", "Day", "Late", "Local", "Offset"]);
});

test("absent selects only records with no value and or_absent adds them to a bound", async () => {
  assert.deepEqual((await chosen({ [lastUsed]: { absent: true } }, "never used")).names, ["Never", "Bare"]);
  assert.deepEqual((await chosen({ [lastUsed]: { before: "2026-01-01", or_absent: true } })).names, ["Old", "Eve", "Never", "Bare", "Local", "Offset"]);
  assert.deepEqual((await chosen({ usageCount: { absent: true } }, "no usage count")).names, ["Next", "Bare"]);
});

test("a number bound compares numbers and canonical number text, below and above", async () => {
  assert.deepEqual((await chosen({ usageCount: { above: 3 } }, "used more than 3 times")).names, ["Eve", "Late", "Offset"]);
  assert.deepEqual((await chosen({ usageCount: { below: 3 } }, "used fewer than 3 times")).names, ["Old", "Never", "Local"]);
  assert.deepEqual((await chosen({ usageCount: { above: 0, below: 5 } }, "used 1 to 4 times")).names, ["Old", "Day", "Late"]);
  assert.deepEqual((await chosen({ usageCount: { below: 0, or_absent: true } }, "negative or none")).names, ["Next", "Bare", "Local"]);
  assert.deepEqual((await chosen({ usageCount: { above: 3 }, [lastUsed]: { before: "2026-01-01" } }, "both")).names, ["Eve", "Offset"]);
});

test("a date inside an array is met by any element, and a bound nothing meets stops with an empty set", async () => {
  assert.deepEqual((await chosen({ "bindings[].boundDateTime": { before: "2025-01-01" } }, "bound before 2025")).names, ["Offset"]);
  const none = await chosen({ [lastUsed]: { before: "2020-01-01" } });
  assert.equal(none.pending.status, "stopped");
  assert.equal(none.pending.stop.reason, "empty_set");
  assert.equal(writes(none.invoker, "fabric/71").length, 0);
});

test("confirming a date-selected set writes only the selected records", async () => {
  const { invoker, start, call } = setup(connectionHandlers({ "fabric/70": () => completed({ value: dated }) }));
  const pending = await start(goal(["fabric/71"], "delete every connection not used since July"), { "g1/path_parameters:connectionId": { from: "person", said: "every connection not used since July", set: { where: { [lastUsed]: { before: "2025-07-01" } } } } });
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/71").map((entry) => entry.values["path:connectionId"]), ["d-1"]);
});

const failedRefresh = {
  "g1/path_parameters:groupId": { from: "person", said: "in workspace ABC", match: { name: "ABC" } },
  "g1/path_parameters:datasetId": { from: "person", said: "every dataset whose refresh history has a record with status Failed", set: { where: { "power-bi/183": { where: { status: "Failed" } } } } },
};
const refreshGoal = goal(["power-bi/184"], "refresh every dataset in workspace ABC that has a failed refresh");
const names = (view) => view.confirmation.set.targets.map((target) => target.name);
const historyReads = (invoker) => writes(invoker, "power-bi/183").map((call) => call.values["path:datasetId"]);

test("a child-list condition reads the parent list once and each parent's child list once, and selects only parents with a matching child record", async () => {
  const { invoker, start, call } = setup(refreshHandlers());
  const pending = await start(refreshGoal, failedRefresh);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.equal(writes(invoker, "power-bi/160").length, 1);
  assert.deepEqual(historyReads(invoker), ["d-sales", "d-costs", "d-new", "d-margins"]);
  assert.ok(writes(invoker, "power-bi/183").every((read) => read.values["path:groupId"] === "g-abc" && read.values["query:$top"] === undefined));
  assert.deepEqual([pending.confirmation.set.count, names(pending)], [2, ["Sales", "Margins"]]);
  assert.equal(writes(invoker, "power-bi/184").length, 0);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "power-bi/184").map((write) => write.values["path:datasetId"]), ["d-sales", "d-margins"]);
  assert.equal(writes(invoker, "power-bi/160").length, 1);
  assert.equal(writes(invoker, "power-bi/183").length, 4);
});

test("a parent with no child records is not selected, and no matching child record anywhere is an empty set", async () => {
  const some = setup(refreshHandlers());
  const answers = { ...failedRefresh, "g1/path_parameters:datasetId": { from: "person", said: "every dataset with a Completed refresh", set: { where: { "power-bi/183": { where: { status: "Completed" } } } } } };
  const pending = await some.start(refreshGoal, answers);
  assert.deepEqual(names(pending), ["Sales", "Costs"]);
  const none = setup(refreshHandlers({ "power-bi/183": () => completed({ value: [] }) }));
  const empty = await none.start(refreshGoal, failedRefresh);
  assert.equal(empty.status, "stopped");
  assert.equal(empty.stop.reason, "empty_set");
  assert.equal(writes(none.invoker, "power-bi/184").length, 0);
});

test("a child-list condition stated with none selects the parents with no record in that list, or with no record that meets the conditions, and says in words which was read", async () => {
  const withNone = (said, none) => ({ ...failedRefresh, "g1/path_parameters:datasetId": { from: "person", said, set: { where: { "power-bi/183": { none } } } } });
  const never = setup(refreshHandlers());
  const empty = await never.start(refreshGoal, withNone("every dataset that was never refreshed", true));
  assert.equal(empty.status, "needs_confirmation", JSON.stringify(empty.stop));
  assert.deepEqual(names(empty), ["New"]);
  assert.match(empty.confirmation.set.conditions_read_as[0], /read for the record holds no record at all\. Only records with none are selected\./u);
  assert.deepEqual(historyReads(never.invoker), ["d-sales", "d-costs", "d-new", "d-margins"]);
  const unfailed = setup(refreshHandlers());
  const clean = await unfailed.start(refreshGoal, withNone("every dataset with no Failed refresh", { status: "Failed" }));
  assert.deepEqual(names(clean), ["Costs", "New"]);
  assert.match(clean.confirmation.set.conditions_read_as[0], /^no record of .* read for the record meets all of this: status equals "Failed".* A record with no record in that list is selected as well\.$/u);
  const partial = setup(refreshHandlers({ "power-bi/183": (values) => completed({ value: refreshes[values["path:datasetId"]] }, { complete: values["path:datasetId"] !== "d-new" }) }));
  const stopped = await partial.start(refreshGoal, withNone("every dataset that was never refreshed", true));
  assert.equal(stopped.stop.reason, "list_incomplete");
  assert.equal(writes(partial.invoker, "power-bi/184").length, 0);
  const gone = setup(refreshHandlers({ "power-bi/183": (values) => values["path:datasetId"] === "d-new" ? { status: "failed", sent: true, http_status: 404, error: { code: "api_error_response", http_status: 404, error_code: "ItemNotFound" } } : completed({ value: refreshes[values["path:datasetId"]] }) }));
  const vanished = await gone.start(refreshGoal, withNone("every dataset with no Failed refresh", { status: "Failed" }));
  assert.deepEqual(names(vanished), ["Costs"]);
  assert.deepEqual(vanished.confirmation.set.gone.records.map((entry) => entry.name), ["New"]);
});

test("a set selected by a field that has no value takes the records without it, with null or with an empty text, and says so", async () => {
  const datasets = [{ id: "d-1", name: "Owned" }, { id: "d-2" }, { id: "d-3", name: null }, { id: "d-4", name: "" }];
  const { start } = setup(refreshHandlers({ "power-bi/160": () => completed({ value: datasets }) }));
  const pending = await start(refreshGoal, { ...failedRefresh, "g1/path_parameters:datasetId": { from: "person", said: "every dataset without a name", set: { where: { name: { absent: true } } } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop ?? pending.questions));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["d-2", "d-3", "d-4"]);
  assert.match(pending.confirmation.set.conditions_read_as[0], /^name has no value \(it is missing, null or empty\)\. Only records without it are selected\./u);
});

test("a child-list condition is applied with the record's own conditions and reads child lists only for the records those leave", async () => {
  const { invoker, start } = setup(refreshHandlers());
  const answers = { ...failedRefresh, "g1/path_parameters:datasetId": { from: "person", said: "the dataset named Margins if it has a Failed ViaApi refresh after 2 November", set: { where: { name: "margins", "power-bi/183": { where: { status: "Failed", refreshType: "ViaApi", startTime: { after: "2026-11-02" } } } } } } };
  const pending = await start(refreshGoal, answers);
  assert.deepEqual(names(pending), ["Margins"]);
  assert.deepEqual(historyReads(invoker), ["d-margins"]);
});

test("an unfinished child read stops the run unless a record read from it already matches", async () => {
  const partial = (matching) => refreshHandlers({ "power-bi/183": (values) => completed({ value: refreshes[values["path:datasetId"]] }, { complete: values["path:datasetId"] === matching ? false : true }) });
  const kept = setup(partial("d-sales"));
  const pending = await kept.start(refreshGoal, failedRefresh);
  assert.deepEqual(names(pending), ["Sales", "Margins"]);
  const undecided = setup(partial("d-costs"));
  const stopped = await undecided.start(refreshGoal, failedRefresh);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "list_incomplete");
  assert.match(stopped.stop.detail, /datasets\/\{datasetId\}\/refreshes/u);
  assert.equal(writes(undecided.invoker, "power-bi/184").length, 0);
});

const removeGoal = (need) => goal(["fabric/77"], need);
const everyWorkspace = { "g1/path_parameters:workspaceId": { from: "person", said: "every workspace", set: "all" } };
const assignments = (said, where) => ({ "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said, set: { where } } });
const kellySaid = "remove kelly@example.com from the role assignments";
const kelly = assignments(kellySaid, { "principal.userDetails.userPrincipalName": "kelly@example.com" });
const deleted = (invoker) => writes(invoker, "fabric/77").map((entry) => [entry.values["path:workspaceId"], entry.values["path:workspaceRoleAssignmentId"]]);
const assignmentReads = (invoker) => writes(invoker, "fabric/75").map((entry) => entry.values["path:workspaceId"]);

test("a condition on a member three levels deep selects by whole value in one named workspace, and never a record that lacks the member", async () => {
  const { invoker, start, call } = setup(roleHandlers());
  const pending = await start(removeGoal(kellySaid), { ...abc, ...kelly });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets, [{ name: "kelly@example.com", id: "ra-1", show: { "principal.type": "User", role: "Owner" } }]);
  assert.equal(pending.confirmation.set.scope, "Only the records of /v1/workspaces/{workspaceId}/roleAssignments that the signed-in account can access were read.");
  assert.deepEqual(deleted(invoker), []);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(invoker), [["ws-abc", "ra-1"]]);
});

test("deeper members and an external identity stated as its value select the same way, and the fields of the earlier cases still select", async () => {
  const targets = async (said, where) => {
    const { start } = setup(roleHandlers());
    const pending = await start(removeGoal(said), { ...abc, ...assignments(said, where) });
    return pending.status === "needs_confirmation" ? pending.confirmation.set.targets.map((target) => target.id) : pending.stop.reason;
  };
  assert.deepEqual(await targets("every inherited assignment", { "grant.origin.channel.review.state": "inherited" }), ["ra-4"]);
  assert.deepEqual(await targets("the app 00000000-0000-0000-0000-00000000AAAA", { "principal.servicePrincipalDetails.aadAppId": "00000000-0000-0000-0000-00000000AAAA" }), ["ra-4"]);
  assert.deepEqual(await targets("every SecurityGroup group", { "principal.groupDetails.groupType": "securitygroup" }), ["ra-3"]);
  assert.deepEqual(await targets("every viewer that is a user", { role: "viewer", "principal.type": "user" }), ["ra-2", "ra-7"]);
  assert.deepEqual(await targets("the owner kelly@example.com", { role: "owner", "principal.userDetails.userPrincipalName": "kelly@example.com" }), ["ra-1"]);
  assert.equal(await targets("remove kelly@example", { "principal.userDetails.userPrincipalName": "kelly@example" }), "empty_set");
});

test("a set inside a set reads the outer list once and the inner list once per outer record, and confirms the targets grouped by outer record", async () => {
  const { invoker, start, call } = setup(roleHandlers());
  const pending = await start(removeGoal(`${kellySaid} of every workspace`), { ...everyWorkspace, ...assignments(`${kellySaid} of every workspace`, { "principal.userDetails.userPrincipalName": "kelly@example.com" }) });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(writes(invoker, "fabric/1").length, 1);
  assert.deepEqual(assignmentReads(invoker), workspaces.map((workspace) => workspace.id));
  assert.deepEqual(deleted(invoker), []);
  const set = pending.confirmation.set;
  assert.equal(set.count, 2);
  assert.equal(set.group_count, 2);
  assert.equal(set.targets, undefined);
  assert.equal(set.scope, "Only the records of /v1/workspaces, /v1/workspaces/{workspaceId}/roleAssignments that the signed-in account can access were read.");
  assert.deepEqual(set.groups, [
    { name: "ABC", id: "ws-abc", count: 1, targets: [{ name: "kelly@example.com", id: "ra-1", show: { "principal.type": "User", role: "Owner", "grant.origin.channel.review.state": "Direct" } }] },
    { name: "Dup", id: "ws-dup-1", count: 1, targets: [{ name: " Kelly@Example.com", id: "ra-6", show: { "principal.type": "User", role: "Viewer" } }] },
  ]);
  assert.equal(pending.items, undefined);
  assert.equal(pending.item_count, 2);
  assert.equal(pending.confirmation.writes[0].requests, 2);
  const inner = pending.steps.find((step) => step.step === "g1/path_parameters:workspaceRoleAssignmentId");
  assert.equal(inner.selected, 2);
  assert.equal(inner.records_read, Object.values(roleAssignments).flat().length);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(invoker), [["ws-abc", "ra-1"], ["ws-dup-1", "ra-6"]]);
  assert.equal(assignmentReads(invoker).length, workspaces.length);
});

test("a set inside a set writes one record at a time and stops at the first write that does not complete", async () => {
  const said = "remove every viewer from every workspace";
  const { invoker, start, call } = setup(roleHandlers({ "fabric/77": (values) => values["path:workspaceRoleAssignmentId"] === "ra-3" ? { status: "failed", sent: true, http_status: 409, error: { code: "api_error_response" } } : completed(null) }));
  const pending = await start(removeGoal(said), { ...everyWorkspace, ...assignments(said, { role: "viewer" }) });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.groups.map((group) => [group.name, group.count]), [["ABC", 3], ["XYZ", 1], ["Dup", 1]]);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "failed");
  assert.deepEqual(deleted(invoker), [["ws-abc", "ra-2"], ["ws-abc", "ra-3"]]);
  assert.deepEqual(done.items.map((item) => item.outcomes.g1), ["completed", "failed", "not_sent", "not_sent", "not_sent"]);
});

test("an outer record with no inner match contributes nothing, and no match under any outer record is an empty set that sends nothing", async () => {
  const said = "remove nobody@example.com from every workspace";
  const { invoker, start } = setup(roleHandlers());
  const stopped = await start(removeGoal(said), { ...everyWorkspace, ...assignments(said, { "principal.userDetails.userPrincipalName": "nobody@example.com" }) });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "empty_set");
  assert.match(stopped.stop.detail, /Only the records the signed-in account can access were read\..* Values of principal\.userDetails\.userPrincipalName in the list: kelly@example\.com, sam@example\.com/u);
  assert.equal(assignmentReads(invoker).length, workspaces.length);
  assert.deepEqual(deleted(invoker), []);
  const none = setup(roleHandlers({ "fabric/1": () => completed({ value: [] }) }));
  const empty = await none.start(removeGoal(said), { ...everyWorkspace, ...assignments(said, { "principal.userDetails.userPrincipalName": "nobody@example.com" }) });
  assert.equal(empty.stop.reason, "empty_set");
  assert.deepEqual(assignmentReads(none.invoker), []);
});

test("nested selection and writes resume across many parents in one run, and a failed inner read names its parent", async () => {
  const said = "remove every viewer from every workspace";
  const parents = Array.from({ length: largeSet + 7 }, (_, index) => ({
    ...workspaces[0], id: `parent-${index}`, displayName: `Workspace ${index}`,
  }));
  const assignmentsOf = (parent) => Array.from({ length: 2 }, (_, index) => ({
    id: `${parent}-ra-${index}`, role: "Viewer", principal: { type: "User" },
  }));
  const large = setup(roleHandlers({
    "fabric/1": () => completed({ value: parents }),
    "fabric/75": (values) => completed({ value: assignmentsOf(values["path:workspaceId"]) }),
  }));
  const pending = await large.start(removeGoal(said), { ...everyWorkspace, ...assignments(said, { role: "viewer" }) });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(deleted(large.invoker), []);
  const expected = parents.flatMap(({ id }) => assignmentsOf(id).map((record) => [id, record.id]));
  assert.equal(pending.confirmation.set.count, expected.length);
  assert.equal(assignmentReads(large.invoker).length, parents.length);
  const targets = await recordPages(large.call, pending.run_id, "targets", expected.length);
  const requests = await recordPages(large.call, pending.run_id, "writes", expected.length, "confirmation");
  assert.deepEqual(targets.map(({ id, parent, request_item }) => [parent.id, id, request_item]), expected.map(([parent, id], index) => [parent, id, index]));
  assert.deepEqual(requests.map(({ body, parent, request_item }) => [body["path:workspaceId"], body["path:workspaceRoleAssignmentId"], parent.id, request_item]),
    expected.map(([parent, id], index) => [parent, id, parent, index]));
  const done = await large.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(large.invoker), expected);
  const denied = setup(roleHandlers({
    "fabric/1": () => completed({ value: [...parents, workspaces[1]] }),
    "fabric/75": (values) => values["path:workspaceId"] === "ws-xyz"
      ? { status: "failed", sent: true, http_status: 403, error: { error_code: "InsufficientPrivileges" } }
      : completed({ value: assignmentsOf(values["path:workspaceId"]) }),
  }));
  const refused = await denied.start(removeGoal(said), { ...everyWorkspace, ...assignments(said, { role: "viewer" }) });
  assert.equal(refused.status, "stopped");
  assert.equal(refused.confirmation, undefined);
  assert.equal(refused.stop.reason, "failed");
  assert.match(refused.stop.detail, /^While reading \/v1\/workspaces\/\{workspaceId\}\/roleAssignments for the record of \/v1\/workspaces named XYZ: Reading fabric\/75 failed: HTTP 403, code InsufficientPrivileges\./u);
  assert.deepEqual(deleted(denied.invoker), []);
});

test("nested refresh history uses each workspace and model, follows pages, and identifies an inaccessible history before approval", async () => {
  const corpus = planningCorpus();
  const operation = "power-bi/183";
  const history = corpus.valueSource(operation);
  const paged = { ...history, document: { ...history.document, lists: history.document.lists.map((list) => ({ ...list, paging: { by: "offset", top: "query_parameters:$top", skip: "query_parameters:$skip", page_size: 1 } })) } };
  const getForm = corpus.form;
  const fixture = { ...corpus, valueSource: (id) => id === operation ? paged : corpus.valueSource(id), async form(id) {
    const form = await getForm(id);
    if (id === operation) form.slot_keys.add("query:$skip");
    return form;
  } };
  const { invoker, start, call } = setup(refreshHandlers({
    "power-bi/132": () => completed({ value: groups.slice(0, 2) }),
    "power-bi/160": (values) => completed({ value: values["path:groupId"] === "g-abc" ? [{ id: "same", name: "Sales" }, { id: "locked", name: "Private" }] : [{ id: "same", name: "Sales" }] }),
    [operation]: (values) => {
      if (values["path:datasetId"] === "locked") return { status: "failed", sent: true, http_status: 403, error: { error_code: "Forbidden" } };
      const statuses = values["path:groupId"] === "g-xyz" ? ["Completed", "Failed"] : ["Completed"];
      return completed({ value: statuses.slice(values["query:$skip"], values["query:$skip"] + 1).map((status) => ({ status })) });
    },
  }), undefined, fixture);
  const request = goal(["power-bi/184"], "Refresh models with a Failed refresh in every workspace");
  const pending = await start(request, { ...failedRefresh, "g1/path_parameters:groupId": { from: "person", said: "every workspace", set: "all" } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.equal(pending.confirmation.set.count, 1);
  assert.deepEqual(pending.confirmation.set.unverified, [{ owner: { name: "ABC", id: "g-abc" }, record: { name: "Private", id: "locked" }, operation, http_status: 403 }]);
  assert.deepEqual(writes(invoker, operation).filter((entry) => entry.values["path:groupId"] === "g-xyz").map((entry) => entry.values["query:$skip"]), [0, 1, 2]);
  assert.equal(writes(invoker, "power-bi/184").length, 0);
  const [target] = await recordPages(call, pending.run_id, "targets", 1);
  assert.deepEqual([target.parent.id, target.id], ["g-xyz", "same"]);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "power-bi/184").map(({ values }) => [values["path:groupId"], values["path:datasetId"]]), [["g-xyz", "same"]]);
});

test("related names in nested identity conditions resolve separately under each owner, including alternatives and exclusions", async () => {
  for (const operator of ["single", "any_of", "none_of"]) {
    const folders = operator === "single" ? "Archive" : "Archive or Old";
    const said = "remove assignments " + (operator === "none_of" ? "not " : "") + "granted through " + folders + " from every workspace";
    const archive = { match: { displayName: "Archive" } };
    const lookup = operator === "single" ? archive : { [operator]: [archive, { match: { displayName: "Old" } }] };
    const { invoker, start, call } = setup(roleHandlers({
      "fabric/1": () => completed({ value: workspaces.slice(0, 2) }),
      "fabric/4": (values) => completed({ value: [{ id: values["path:workspaceId"], displayName: "Archive" }] }),
      "fabric/75": () => completed({ value: workspaces.slice(0, 2).map(({ id }) => ({ id, grant: { origin: { folderId: id } } })) }),
    }));
    const pending = await start(removeGoal(said), { ...everyWorkspace, ...assignments(said, { "grant.origin.folderId": lookup }) });
    assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop ?? pending.questions));
    assert.deepEqual(writes(invoker, "fabric/4").map(({ values }) => values["path:workspaceId"]), ["ws-abc", "ws-xyz"]);
    assert.deepEqual(deleted(invoker), []);
    const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
    assert.equal(done.status, "completed");
    assert.deepEqual(deleted(invoker), operator === "none_of" ? [["ws-abc", "ws-xyz"], ["ws-xyz", "ws-abc"]] : [["ws-abc", "ws-abc"], ["ws-xyz", "ws-xyz"]]);
  }
});

test("an inaccessible related list cannot satisfy a negative condition or trigger a write", async () => {
  const { invoker, start } = setup(refreshHandlers({
    "power-bi/160": () => completed({ value: [{ id: "locked", name: "Private" }] }),
    "power-bi/183": () => ({ status: "failed", sent: true, http_status: 403, error: { error_code: "Forbidden" } }),
  }));
  const said = "refresh models with no failed refreshes across all workspaces";
  const stopped = await start(goal(["power-bi/184"], said), {
    "g1/path_parameters:groupId": { from: "person", said: "all workspaces", set: "all" },
    "g1/path_parameters:datasetId": { from: "person", said, set: { where: { "power-bi/183": { none: { status: "Failed" } } } } },
  });
  assert.equal(stopped.status, "stopped");
  assert.match(stopped.stop.detail, /verified/u);
  assert.deepEqual(stopped.stop.facts.unverified.map(({ owner, record }) => [owner.id, record.id]), groups.map(({ id }) => [id, "locked"]));
  assert.equal(stopped.confirmation, undefined);
  assert.equal(writes(invoker, "power-bi/184").length, 0);
});

test("a nested identity condition can bind a lookup from the inner record itself", async () => {
  const corpus = planningCorpus();
  const entry = structuredClone(corpus.valueSource("fabric/75"));
  const condition = entry.document.lists[0].conditions.find((c) => c.member.endsWith("grant.origin.folderId"));
  condition.resource.context = [{ input: "path_parameters:workspaceId", from_member: "response:value[].sourceWorkspace" }];
  const fixture = { ...corpus, valueSource: (id) => id === "fabric/75" ? entry : corpus.valueSource(id) };
  const said = "remove assignments granted through Archive from every workspace";
  const { invoker, start, call } = setup(roleHandlers({
    "fabric/1": () => completed({ value: workspaces.slice(0, 2) }),
    "fabric/75": (values) => completed({ value: [
      { id: "included", sourceWorkspace: "other", grant: { origin: { folderId: "f-other" } } },
      { id: "excluded", sourceWorkspace: values["path:workspaceId"], grant: { origin: { folderId: "f-other" } } },
    ] }),
    "fabric/4": (values) => completed({ value: [{ id: "f-" + values["path:workspaceId"], displayName: "Archive" }] }),
  }), undefined, fixture);
  const pending = await start(removeGoal(said), { ...everyWorkspace, ...assignments(said, { "grant.origin.folderId": { match: { displayName: "Archive" } } }) });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop ?? pending.questions));
  assert.deepEqual(writes(invoker, "fabric/4").map(({ values }) => values["path:workspaceId"]), ["other", "ws-abc", "ws-xyz"]);
  assert.deepEqual(deleted(invoker), []);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(invoker), [["ws-abc", "included"], ["ws-xyz", "included"]]);
});

test("ambiguous names within a nested parent stop before any write", async () => {
  const said = "remove assignments granted through Archive from every workspace";
  const { invoker, start } = setup(roleHandlers({
    "fabric/4": () => completed({ value: [{ id: "one", displayName: "Archive" }, { id: "two", displayName: "Archive" }] }),
  }));
  const stopped = await start(removeGoal(said), { ...everyWorkspace, ...assignments(said, { "grant.origin.folderId": { match: { displayName: "Archive" } } }) });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "record_condition_ambiguous");
  assert.match(stopped.stop.detail, /ABC/u);
  assert.deepEqual(deleted(invoker), []);
});

test("a value of the outer record fills an input of each inner record's request", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/10": () => completed({ id: "copy" }) }));
  const pending = await start(goal(["power-bi/10"], "clone every report of every workspace"), {
    "g1/path_parameters:groupId": { from: "person", said: "every workspace", set: "all" },
    "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
    "g1/body:name": { from: "person", said: "name each copy after its workspace", from_record: { set: "g1/path_parameters:groupId", member: "name" } },
  });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, groups.length * 3);
  assert.deepEqual(pending.confirmation.set.groups.map((group) => [group.name, group.count]), groups.map((group) => [group.name, 3]));
  assert.equal(pending.confirmation.set.scope, "Only the records of /v1.0/myorg/groups, /v1.0/myorg/groups/{groupId}/reports that the signed-in account can access were read.");
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "power-bi/10").slice(0, 4).map((entry) => [entry.values["path:groupId"], entry.values["path:reportId"], entry.values["body:name"]]), [["g-abc", "r-1", "ABC"], ["g-abc", "r-2", "ABC"], ["g-abc", "r-3", "ABC"], ["g-xyz", "r-1", "XYZ"]]);
});

const typed = [
  { id: "y-1", displayName: "Reports share", connectionDetails: { type: "File" } },
  { id: "y-2", displayName: "Landing", connectionDetails: { type: " folder " } },
  { id: "y-3", displayName: "Lake", connectionDetails: { type: "AzureDataLakeStorage" } },
  { id: "y-4", displayName: "Warehouse", connectionDetails: { type: "SQL" } },
  { id: "y-5", displayName: "Untyped" },
  { id: "y-6", displayName: "Null type", connectionDetails: { type: null } },
];

async function connectionsBy(said, where) {
  const { invoker, start, call } = setup(connectionHandlers({ "fabric/70": () => completed({ value: typed }) }));
  const view = await start(goal(["fabric/71"], said), { "g1/path_parameters:connectionId": { from: "person", said, set: { where } } });
  return { view, invoker, call, names: view.confirmation?.set.targets.map((target) => target.name) };
}

test("any_of reads the list once, confirms every record with one of the values by name in one confirmation and deletes them in one run", async () => {
  const { view, invoker, call, names } = await connectionsBy("delete every File or Folder connection", { "connectionDetails.type": { any_of: ["File", "Folder"] } });
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.stop));
  assert.deepEqual(names, ["Reports share", "Landing"]);
  assert.deepEqual([view.confirmation.set.count, view.confirmation.set.records_read], [2, typed.length]);
  assert.deepEqual(view.confirmation.set.conditions_read_as, ["connectionDetails.type is one of: \"File\", \"Folder\". A record without it is not selected."]);
  assert.ok(view.confirmation.stated.some((entry) => entry.said === "delete every File or Folder connection" && entry.binding.where[0].alternatives.operator === "any_of"));
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/70"]);
  const done = await call({ run_id: view.run_id, confirm: view.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/71").map((write) => write.values["path:connectionId"]), ["y-1", "y-2"]);
  assert.equal(writes(invoker, "fabric/70").length, 1);
});

test("none_of selects every record with another value and every record without the field, and the confirmation says so", async () => {
  const { view, invoker, call, names } = await connectionsBy("delete every connection except the AzureDataLakeStorage ones", { "connectionDetails.type": { none_of: ["AzureDataLakeStorage"] } });
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.stop));
  assert.deepEqual(names, ["Reports share", "Landing", "Warehouse", "Untyped", "Null type"]);
  assert.deepEqual([view.confirmation.set.count, view.confirmation.set.records_read], [5, typed.length]);
  assert.deepEqual(view.confirmation.set.conditions_read_as, ["connectionDetails.type is none of: \"AzureDataLakeStorage\". A record without it is selected. 2 of the 5 selected records have no value for it."]);
  assert.equal(writes(invoker, "fabric/71").length, 0);
  const done = await call({ run_id: view.run_id, confirm: view.confirmation.digest });
  assert.deepEqual(writes(invoker, "fabric/71").map((write) => write.values["path:connectionId"]), ["y-1", "y-2", "y-4", "y-5", "y-6"]);
  assert.equal(done.status, "completed");
});

test("several excluded values and a condition beside them must all hold", async () => {
  assert.deepEqual((await connectionsBy("everything except File and SQL", { "connectionDetails.type": { none_of: ["file", "sql"] } })).names, ["Landing", "Lake", "Untyped", "Null type"]);
  assert.deepEqual((await connectionsBy("everything except File and SQL, named Lake or Untyped", { "connectionDetails.type": { none_of: ["file", "sql"] }, displayName: { any_of: ["Lake", "Untyped"] } })).names, ["Lake", "Untyped"]);
});

test("an excluded text value that no record read has stops the run instead of selecting every record", async () => {
  const { view, invoker } = await connectionsBy("delete every connection except the Azure Data Lake Storage ones", { "connectionDetails.type": { none_of: ["Azure Data Lake Storage"] } });
  assert.equal(view.status, "stopped");
  assert.equal(view.stop.reason, "exclusion_unmatched");
  assert.match(view.stop.detail, /No record of \/v1\/connections has connectionDetails\.type equal to "Azure Data Lake Storage"/u);
  assert.match(view.stop.detail, /AzureDataLakeStorage/u);
  assert.equal(view.confirmation, undefined);
  assert.equal(writes(invoker, "fabric/71").length, 0);
  const partly = await connectionsBy("everything except File and Oracle", { "connectionDetails.type": { none_of: ["File", "Oracle"] } });
  assert.equal(partly.view.stop.reason, "exclusion_unmatched");
  assert.match(partly.view.stop.detail, /"Oracle"/u);
});

test("an included value among several that no record has is reported with the set, and none matching is an empty set", async () => {
  const { view, names } = await connectionsBy("delete every File or Oracle connection", { "connectionDetails.type": { any_of: ["File", "Oracle"] } });
  assert.equal(view.status, "needs_confirmation");
  assert.deepEqual(names, ["Reports share"]);
  assert.ok(view.notes.some((note) => /No record of \/v1\/connections has connectionDetails\.type equal to "Oracle"/u.test(note)));
  const none = await connectionsBy("delete every Oracle or Db2 connection", { "connectionDetails.type": { any_of: ["Oracle", "Db2"] } });
  assert.equal(none.view.stop.reason, "empty_set");
  assert.equal(writes(none.invoker, "fabric/71").length, 0);
});

async function itemsBy(said, where, records = items) {
  const { invoker, start, call } = setup(listHandlers({ "fabric/2": (values) => completed({ value: records.filter((item) => values["query:type"] === undefined || item.type === values["query:type"]) }), "fabric/3": () => completed(null), "fabric/94": () => completed({ value: [{ id: "tag-fin", displayName: "Finance" }, { id: "tag-oth", displayName: "Other" }] }) }));
  const view = await start(goal(["fabric/3"], said), byCondition(said, where));
  return { view, invoker, call, names: view.confirmation?.set.targets.map((target) => target.name) };
}

test("allowed values stated with any_of or none_of are read without the list's filter, and an excluded allowed value no record has excludes nothing", async () => {
  const either = await itemsBy("every report or semantic model", { type: { any_of: ["report", "semantic model"] } });
  assert.deepEqual(either.names, ["Sales", "Costs", "Model", "Margins"]);
  const except = await itemsBy("everything except reports", { type: { none_of: ["report"] } });
  assert.deepEqual(except.names, ["Model"]);
  assert.equal(writes(except.invoker, "fabric/2")[0].values["query:type"], undefined);
  const unused = await itemsBy("everything except lakehouses", { type: { none_of: ["lakehouse"] } });
  assert.equal(unused.view.status, "needs_confirmation");
  assert.deepEqual(unused.names, ["Sales", "Costs", "Model", "Margins"]);
});

test("each value of an identity condition is resolved through its list: any_of selects the union and none_of the rest", async () => {
  const either = await itemsBy("everything in folder Q1 or Archive", { folderId: { any_of: [{ match: { displayName: "Q1" } }, { match: { displayName: "Archive" } }] } }, [...items, { id: "it-5", displayName: "Loose", type: "Report" }]);
  assert.equal(either.view.status, "needs_confirmation", JSON.stringify(either.view.stop ?? either.view.questions));
  assert.deepEqual(either.names, ["Sales", "Costs", "Model", "Margins"]);
  assert.equal(writes(either.invoker, "fabric/4").length, 1);
  assert.deepEqual(either.view.confirmation.set.conditions_read_as, ["folderId is one of: Q1 (ID f-1), Archive (ID f-2). A record without it is not selected."]);
  const except = await itemsBy("everything not in folder Archive", { folderId: { none_of: [{ match: { displayName: "Archive" } }] } }, [...items, { id: "it-5", displayName: "Loose", type: "Report" }]);
  assert.deepEqual(except.names, ["Sales", "Model", "Margins", "Loose"]);
  assert.deepEqual(except.view.confirmation.set.conditions_read_as, ["folderId is none of: Archive (ID f-2). A record without it is selected. 1 of the 4 selected records have no value for it."]);
  const byId = await itemsBy("everything not in folder f-9", { folderId: { none_of: ["f-9"] } });
  assert.equal(byId.view.stop.reason, "exclusion_unmatched");
});

test("a misspelt name in none_of asks at that value's own ref before anything is selected, and the chosen record continues the run", async () => {
  const { view, invoker, call } = await itemsBy("everything not in folder Archiv", { folderId: { none_of: [{ match: { displayName: "Archiv" } }] } });
  assert.equal(view.status, "needs_answer");
  assert.equal(view.stop?.reason ?? "no_match", "no_match");
  assert.equal(view.questions[0].ref, "g1/body:items/where:folderId/each:0");
  assert.equal(writes(invoker, "fabric/2").length, 0);
  const archive = view.questions[0].facts.candidates.find((candidate) => candidate.name === "Archive");
  const picked = await call({ run_id: view.run_id, answers: { "g1/body:items/where:folderId/each:0": { from: "person", said: "I meant Archive", token: archive.token } } });
  assert.equal(picked.status, "needs_confirmation", JSON.stringify(picked.stop ?? picked.questions));
  assert.deepEqual(picked.confirmation.set.targets.map((target) => target.name), ["Sales", "Model", "Margins"]);
  assert.equal(writes(invoker, "fabric/3").length, 0);
  assert.match(picked.confirmation.set.conditions_read_as[0], /^folderId is none of: Archive \(ID f-2\)\./u);
});

test("a condition answered by choosing a candidate is read back with that record's name and ID, never as null", async () => {
  const { view, call } = await itemsBy("everything in folder Archiv", { folderId: { match: { displayName: "Archiv" } } });
  assert.equal(view.status, "needs_answer");
  const archive = view.questions[0].facts.candidates.find((candidate) => candidate.name === "Archive");
  const picked = await call({ run_id: view.run_id, answers: { [view.questions[0].ref]: { from: "person", said: "I meant Archive", token: archive.token } } });
  assert.equal(picked.status, "needs_confirmation", JSON.stringify(picked.stop ?? picked.questions));
  assert.deepEqual(picked.confirmation.set.conditions_read_as, ["folderId is Archive (ID f-2). A record without it is not selected."]);
  assert.doesNotMatch(JSON.stringify(picked.confirmation.set.conditions_read_as), /null/u);
});

test("inside a list of the record, any_of means some element has one of the values and none_of means no element has any of them", async () => {
  const either = await itemsBy("everything tagged Finance or Other", { "tags[].displayName": { any_of: ["finance", "other"] } }, tagged);
  assert.deepEqual(either.names, ["Budget", "Roster", "Upper"]);
  const except = await itemsBy("everything not tagged Finance", { "tags[].displayName": { none_of: ["finance"] } }, tagged);
  assert.deepEqual(except.names, ["Roster", "Empty", "Absent", "Partial", "Nulls", "NotArray"]);
  assert.deepEqual(except.view.confirmation.set.conditions_read_as, ["no element of tags[].displayName is any of: \"finance\". A record with no element is selected. 4 of the 6 selected records have no value for it."]);
  const beside = await itemsBy("everything not tagged Finance where ann@example.com is owner", { "tags[].displayName": { none_of: ["finance"] }, "users[].identifier": "ann@example.com", "users[].accessRight": "owner" }, tagged);
  assert.deepEqual(beside.names, ["Roster"]);
  const sameElement = await itemsBy("everything where ann@example.com or bob@example.com is owner", { "users[].identifier": { any_of: ["ann@example.com", "bob@example.com"] }, "users[].accessRight": "owner" }, tagged);
  assert.deepEqual(sameElement.names, ["Budget", "Roster"]);
  const byTag = await itemsBy("everything not tagged Finance", { "tags[].id": { none_of: [{ match: { displayName: "Finance" } }] } }, tagged);
  assert.deepEqual(byTag.names, ["Roster", "Empty", "Absent", "Upper", "Partial", "Nulls", "NotArray"]);
});

test("any_of inside a child-list condition selects parents with a child record that has one of the values", async () => {
  const { invoker, start } = setup(refreshHandlers());
  const said = "every dataset with a Failed or Completed refresh";
  const pending = await start(refreshGoal, { ...failedRefresh, "g1/path_parameters:datasetId": { from: "person", said, set: { where: { "power-bi/183": { where: { status: { any_of: ["Failed", "Completed"] } } } } } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(names(pending), ["Sales", "Costs", "Margins"]);
  assert.equal(writes(invoker, "power-bi/184").length, 0);
});

test("none_of in the inner set of a set inside a set keeps records without the field and is checked over every outer record's read", async () => {
  const { invoker, start } = setup(roleHandlers());
  const said = "remove everyone except sam@example.com from the role assignments of every workspace";
  const answers = (value) => ({
    "g1/path_parameters:workspaceId": { from: "person", said: "every workspace", set: "all" },
    "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said, set: { where: { "principal.userDetails.userPrincipalName": { none_of: [value] } } } },
  });
  const pending = await start(goal(["fabric/77"], said), answers("sam@example.com"));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(pending.confirmation.set.groups.map((group) => [group.name, group.targets.map((target) => target.id)]), [["ABC", ["ra-1", "ra-3", "ra-4", "ra-7"]], ["Dup", ["ra-6"]]]);
  assert.equal(pending.confirmation.set.records_read, 7);
  const typo = await start(goal(["fabric/77"], "remove everyone except sam@example.org from the role assignments of every workspace"), {
    ...answers("sam@example.org"),
    "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said: "everyone except sam@example.org", set: { where: { "principal.userDetails.userPrincipalName": { none_of: ["sam@example.org"] } } } },
  });
  assert.equal(typo.stop.reason, "exclusion_unmatched");
  assert.equal(writes(invoker, "fabric/77").length, 0);
});

const named = [
  { id: "w-1", displayName: "Test alpha" },
  { id: "w-2", displayName: "beta TEST" },
  { id: "w-3", displayName: " Contest entries " },
  { id: "w-4", displayName: "Production" },
  { id: "w-5", displayName: null },
  { id: "w-6" },
  { id: "w-7", displayName: "Café test" },
  { id: "w-8", displayName: 5 },
  { id: "w-9", displayName: ["Test"] },
];

async function workspacesBy(said, where) {
  const { invoker, start, call } = setup(listHandlers({ "fabric/1": () => completed({ value: named }), "fabric/22": () => completed(null) }));
  const view = await start(goal(["fabric/22"], said), { "g1/path_parameters:workspaceId": { from: "person", said, set: { where } } });
  return { view, invoker, call, ids: view.confirmation?.set.targets.map((target) => target.id) };
}

test("contains reads the list once, confirms every matching workspace by name in one confirmation and deletes them in one run", async () => {
  const said = "delete every workspace whose name contains Test";
  const { view, invoker, call, ids } = await workspacesBy(said, { displayName: { contains: "Test" } });
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.stop));
  assert.deepEqual(ids, ["w-1", "w-2", "w-3", "w-7"]);
  assert.deepEqual(view.confirmation.set.targets.map((target) => target.name), ["Test alpha", "beta TEST", " Contest entries ", "Café test"]);
  assert.deepEqual([view.confirmation.set.count, view.confirmation.set.records_read], [4, named.length]);
  assert.deepEqual(view.confirmation.set.conditions_read_as, ["displayName contains \"Test\", ignoring case and outer spaces. A record without it is not selected."]);
  assert.ok(view.confirmation.stated.some((entry) => entry.said === said && JSON.stringify(entry.binding.where[0].tests) === JSON.stringify([{ operator: "contains", operand: "Test" }])));
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/1"]);
  const done = await call({ run_id: view.run_id, confirm: view.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/22").map((write) => write.values["path:workspaceId"]), ["w-1", "w-2", "w-3", "w-7"]);
  assert.equal(writes(invoker, "fabric/1").length, 1);
});

test("starts_with and ends_with select the same way, ignoring case, outer spaces and the Unicode form, and never a record without text", async () => {
  assert.deepEqual((await workspacesBy("every workspace whose name starts with test", { displayName: { starts_with: "test" } })).ids, ["w-1"]);
  assert.deepEqual((await workspacesBy("every workspace whose name ends with TEST", { displayName: { ends_with: "TEST" } })).ids, ["w-2", "w-7"]);
  assert.deepEqual((await workspacesBy("every workspace whose name ends with entries", { displayName: { ends_with: "entries" } })).ids, ["w-3"]);
  assert.deepEqual((await workspacesBy("every workspace whose name starts with CONTEST", { displayName: { starts_with: "CONTEST" } })).ids, ["w-3"]);
  assert.deepEqual((await workspacesBy("every workspace whose name starts with Café", { displayName: { starts_with: "Café" } })).ids, ["w-7"]);
  assert.deepEqual((await workspacesBy("every workspace whose name contains 5", { displayName: { contains: "5" } })).view.stop.reason, "empty_set");
});

test("a fragment that matches nothing is an empty set that names the values the list holds, and nothing is sent", async () => {
  const { view, invoker } = await workspacesBy("delete every workspace whose name contains Staging", { displayName: { contains: "Staging" } });
  assert.equal(view.status, "stopped");
  assert.equal(view.stop.reason, "empty_set");
  assert.match(view.stop.detail, /Values of displayName in the list: Test alpha/u);
  assert.equal(view.confirmation, undefined);
  assert.equal(writes(invoker, "fabric/22").length, 0);
});

test("a plain value is still compared with the whole text: part of a name selects nothing", async () => {
  const part = await workspacesBy("delete every workspace whose name contains Test", { displayName: "Test" });
  assert.equal(part.view.stop.reason, "empty_set");
  assert.equal(writes(part.invoker, "fabric/22").length, 0);
  assert.deepEqual((await workspacesBy("delete the workspaces named test alpha", { displayName: "test alpha" })).ids, ["w-1"]);
  assert.deepEqual((await workspacesBy("delete the workspaces named Contest entries", { displayName: "Contest entries" })).ids, ["w-3"]);
});

test("a fragment among any_of or none_of values, and beside another condition, selects with them", async () => {
  const either = await connectionsBy("delete every connection named Lake or whose name starts with Re", { displayName: { any_of: ["Lake", { starts_with: "Re" }] } });
  assert.deepEqual(either.names, ["Reports share", "Lake"]);
  assert.deepEqual(either.view.confirmation.set.conditions_read_as, ["displayName is one of: \"Lake\", starts with \"Re\". A record without it is not selected."]);
  const except = await connectionsBy("delete every connection except those whose name ends with share", { displayName: { none_of: [{ ends_with: "share" }] } });
  assert.deepEqual(except.names, ["Landing", "Lake", "Warehouse", "Untyped", "Null type"]);
  const beside = await connectionsBy("delete every file connection whose name contains type or share", { "connectionDetails.type": "file", displayName: { any_of: [{ contains: "type" }, { contains: "share" }] } });
  assert.deepEqual(beside.names, ["Reports share"]);
  const both = await connectionsBy("delete every connection whose name starts with La and whose type contains lake", { displayName: { starts_with: "La" }, "connectionDetails.type": { contains: "lake" } });
  assert.deepEqual(both.names, ["Lake"]);
});

test("an excluded fragment that no record has stops the run, and an included one is reported with the set", async () => {
  const { view, invoker } = await connectionsBy("delete every connection except those whose name starts with Zz", { displayName: { none_of: [{ starts_with: "Zz" }] } });
  assert.equal(view.stop.reason, "exclusion_unmatched");
  assert.match(view.stop.detail, /No record of \/v1\/connections has a displayName that starts with "Zz"/u);
  assert.match(view.stop.detail, /Reports share/u);
  assert.equal(writes(invoker, "fabric/71").length, 0);
  const included = await connectionsBy("delete every connection named Lake or whose name contains Zz", { displayName: { any_of: ["Lake", { contains: "Zz" }] } });
  assert.deepEqual(included.names, ["Lake"]);
  assert.ok(included.view.notes.some((note) => /has a displayName that contains "Zz"/u.test(note)));
});

test("a fragment inside a list of the record is met by any element, and inside a child-list condition by any record of that list", async () => {
  const tags = await itemsBy("everything with a tag that starts with fin", { "tags[].displayName": { starts_with: "fin" } }, tagged);
  assert.deepEqual(tags.names, ["Budget", "Upper", "Partial"]);
  assert.deepEqual(tags.view.confirmation.set.conditions_read_as, ["at least one element of tags[].displayName starts with \"fin\", ignoring case and outer spaces. A record with no element is not selected."]);
  const without = await itemsBy("everything with no tag that ends with team", { "tags[].displayName": { none_of: [{ ends_with: "team" }] } }, tagged);
  assert.deepEqual(without.names, ["Budget", "Roster", "Empty", "Absent", "Upper", "Nulls", "NotArray"]);
  const { start } = setup(refreshHandlers());
  const said = "every dataset with a refresh whose status starts with fail";
  const pending = await start(refreshGoal, { ...failedRefresh, "g1/path_parameters:datasetId": { from: "person", said, set: { where: { "power-bi/183": { where: { status: { starts_with: "fail" } } } } } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(names(pending), ["Sales", "Margins"]);
});

const definitions = {
  "it-1": { parts: [{ path: "definition.pbir", payload: "c2FsZXMtcGJpcg==", payloadType: "InlineBase64" }, { path: "report.json", payload: "c2FsZXMtcmVwb3J0", payloadType: "InlineBase64" }] },
  "it-2": { format: "PBIR", parts: [{ path: "report.json", payload: "Y29zdHM=", payloadType: "InlineBase64" }] },
  "it-4": { format: "PBIR", parts: [{ path: "report.json", payload: "bWFyZ2lucw==", payloadType: "InlineBase64" }] },
};
const copyHandlers = (overrides = {}) => listHandlers({ "fabric/365": (values) => completed({ definition: definitions[values["path:itemId"]] }), "fabric/344": () => completed({ id: "it-new" }), ...overrides });
const copyTarget = {
  "g2/path_parameters:workspaceId": { from: "person", said: "to workspace XYZ", match: { displayName: "XYZ" } },
  "g2/body:type": { from: "person", said: "the Sales report", value: "Report" },
};
const copyOne = {
  "g1/path_parameters:workspaceId": { from: "person", said: "from workspace ABC", match: { displayName: "ABC" } },
  "g1/path_parameters:itemId": { from: "person", said: "the Sales report", match: { displayName: "Sales" } },
  ...copyTarget,
  "g2/body:displayName": { from: "person", said: "as Sales copy", value: "Sales copy" },
};
const copyGoal = goal(["fabric/365", "fabric/344"], "copy the Sales report from workspace ABC to workspace XYZ as Sales copy");

test("a run reads the definition without asking, stops once for confirmation and creates the item with the parts unchanged", async () => {
  const { invoker, start, call } = setup(copyHandlers());
  const pending = await start(copyGoal, copyOne);
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(writes(invoker, "fabric/365").map((entry) => entry.values), [{ "path:workspaceId": "ws-abc", "path:itemId": "it-1" }]);
  assert.equal(writes(invoker, "fabric/344").length, 0);
  assert.deepEqual(pending.confirmation.writes.map((entry) => entry.step), ["g2"]);
  assert.deepEqual(pending.confirmation.writes[0].shown[0].body, { "path:workspaceId": "ws-xyz", "body:displayName": "Sales copy", "body:type": "Report", "body:definition.parts": definitions["it-1"].parts });
  assert.ok(pending.confirmation.stated.some((entry) => entry.said === "the Sales report"));
  assert.ok(pending.confirmation.stated.some((entry) => entry.said === "to workspace XYZ"));
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/344").map((entry) => entry.values["body:definition.parts"]), [definitions["it-1"].parts]);
  assert.equal(Object.hasOwn(writes(invoker, "fabric/344")[0].values, "body:definition.format"), false);
  assert.equal(writes(invoker, "fabric/365").length, 1);
});

test("a read that returns no content stops the run before anything is written", async () => {
  const { invoker, start } = setup(copyHandlers({ "fabric/365": () => completed({}) }));
  const stopped = await start(copyGoal, copyOne);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "handed_value_missing");
  assert.match(stopped.stop.detail, /g2\/body:definition/u);
  assert.equal(writes(invoker, "fabric/344").length, 0);
});

test("every record of a set is copied with its own content after one confirmation", async () => {
  const { invoker, start, call } = setup(copyHandlers());
  const pending = await start(goal(["fabric/365", "fabric/344"], "copy every report in workspace ABC to workspace XYZ under the same name"), {
    "g1/path_parameters:workspaceId": copyOne["g1/path_parameters:workspaceId"],
    "g1/path_parameters:itemId": { from: "person", said: "every report", set: { where: { type: "report" } } },
    ...copyTarget,
    "g2/body:type": { from: "person", said: "every report", value: "report" },
    "g2/body:displayName": { from: "person", said: "under the same name", from_record: { set: "g1/path_parameters:itemId", member: "displayName" } },
  });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, 3);
  assert.equal(writes(invoker, "fabric/365").length, 3);
  assert.equal(writes(invoker, "fabric/344").length, 0);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/344").map((entry) => [entry.values["body:displayName"], entry.values["body:definition.format"], entry.values["body:definition.parts"]]), [
    ["Sales", undefined, definitions["it-1"].parts], ["Costs", "PBIR", definitions["it-2"].parts], ["Margins", "PBIR", definitions["it-4"].parts],
  ]);
});

const deleteAll = {
  "g1/path_parameters:groupId": { from: "person", said: "in workspace ABC", match: { name: "ABC" } },
  "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
};
const deleteGoal = goal(["power-bi/12"], "delete every report in workspace ABC and tell me which could not be deleted");
const manyReports = Array.from({ length: 10 }, (_, index) => ({ id: `m-${index}`, name: `Report ${index}` }));
const ownedByOther = { status: "failed", sent: true, http_status: 403, error: { code: "api_error_response", http_status: 403, error_code: "InsufficientPrivileges", error_message: "The caller is not the owner.", error_text: "x".repeat(4096) } };

function deleteHandlers(failing, records = manyReports, outcome = ownedByOther) {
  return listHandlers({ "power-bi/11": () => completed({ value: records }), "power-bi/12": (values) => failing.includes(values["path:reportId"]) ? outcome : completed(null) });
}

function deletedReports(invoker) {
  return writes(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]);
}

test("a set's confirmation offers carrying on past refused records as a second digest, and the confirmation's own digest still stops at the first failure", async () => {
  const { invoker, start, call } = setup(deleteHandlers(["m-1"]));
  const pending = await start(deleteGoal, deleteAll);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.on_failure, undefined);
  assert.equal(pending.counts, undefined);
  assert.match(pending.confirmation.on_failure, /stops at the first record that does not complete/u);
  assert.match(pending.confirmation.skip_failures.digest, /^[a-f0-9]{64}$/u);
  assert.notEqual(pending.confirmation.skip_failures.digest, pending.confirmation.digest);
  assert.match(pending.confirmation.failure_question, /should I stop there or keep working on the other items/u);
  assert.match(pending.confirmation.failure_question, /cannot tell whether a change went through/u);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "failed");
  assert.equal(done.on_failure, undefined);
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
  assert.deepEqual(done.counts.records, { completed: 1, failed: 1, not_sent: manyReports.length - 2 });
  assert.equal(done.not_completed_count, manyReports.length - 1);
  assert.deepEqual(done.not_completed[0].failures, [{ step: "g1", http_status: 403, code: "api_error_response", error_code: "InsufficientPrivileges", error_message: "The caller is not the owner." }]);
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest }), { code: "confirmation_mismatch" });
  assert.equal(deletedReports(invoker).length, 2);
});

test("with the person's choice a refused record is passed over, every other record is attempted once, and the result names the refused record with the service's reason", async () => {
  const { invoker, start, call } = setup(deleteHandlers(["m-1"]));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "records_failed");
  assert.equal(done.stop.detail, `1 of ${manyReports.length} records did not complete; not_completed names each with the reason. The other records are done and nothing was sent twice.`);
  assert.match(done.on_failure, /passed over/u);
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
  assert.deepEqual(done.counts, { records: { completed: manyReports.length - 1, failed: 1 }, steps: { g1: { completed: manyReports.length - 1, failed: 1 } } });
  assert.equal(done.not_completed_count, 1);
  assert.deepEqual(done.not_completed, [{ item: "Report 1", id: "m-1", state: "failed", outcomes: { g1: "failed" }, failures: [{ step: "g1", http_status: 403, code: "api_error_response", error_code: "InsufficientPrivileges", error_message: "The caller is not the owner." }] }]);
  const page = await call({ run_id: pending.run_id, read: { not_completed: true } });
  assert.equal(page.total, 1);
  assert.equal(page.not_completed[0].item, "Report 1");
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest }), { code: "confirmation_mismatch" });
  assert.equal(deletedReports(invoker).length, manyReports.length);
});

test("a request that could not be sent for one record is passed over like a refusal, and the other records still run", async () => {
  const unsent = { status: "refused", sent: false, error: { code: "request_too_large" } };
  const { invoker, start, call } = setup(deleteHandlers(["m-0", "m-1", "m-3", "m-4"], manyReports, unsent));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.stop.reason, "records_failed");
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
  assert.deepEqual(done.counts.records, { refused: 4, completed: manyReports.length - 4 });
  assert.deepEqual(done.not_completed.map((entry) => [entry.item, entry.state, entry.failures[0].code]), ["Report 0", "Report 1", "Report 3", "Report 4"].map((name) => [name, "refused", "request_too_large"]));
});

for (const failureCount of [3, manyReports.length]) {
  test(`an approved batch continues across ${failureCount} consecutive failures and accounts for every report`, async () => {
    const failed = manyReports.slice(0, failureCount);
    const { invoker, start, call } = setup(deleteHandlers(failed.map((report) => report.id)));
    const pending = await start(deleteGoal, deleteAll);
    const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
    assert.equal(done.stop.reason, "records_failed");
    assert.equal(done.counts.records.failed, failureCount);
    assert.equal(done.counts.records.completed ?? 0, manyReports.length - failureCount);
    assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
    assert.deepEqual(done.not_completed.map((item) => item.id), failed.map((report) => report.id));
    assert.ok(done.not_completed.every((item) => item.failures[0].error_code === "InsufficientPrivileges"));
  });
}

test("an uncertain outcome still stops the run under the choice to carry on, and is never resent", async () => {
  const timeout = { status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } };
  const { invoker, start, call } = setup(deleteHandlers(["m-1"], manyReports, timeout));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "uncertain");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
  assert.deepEqual(done.counts.records, { completed: 1, uncertain: 1, not_sent: manyReports.length - 2 });
  assert.equal(done.not_completed[0].state, "uncertain");
  assert.match(done.not_completed[0].notes[0], /never resent/u);
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  const again = await start(deleteGoal, deleteAll);
  assert.equal(again.status, "stopped");
  assert.equal(again.stop.reason, "uncertain_earlier");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
});

test("a throttled record still stops the run under the choice to carry on", async () => {
  const { invoker, start, call } = setup(deleteHandlers(["m-1"], manyReports, { status: "throttled", sent: true, http_status: 429, error: { code: "api_error_response" } }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "throttled");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
});

test("when a record takes several operations, a refused step skips the rest for that record only and releases its confirmed write", async () => {
  const { invoker, start, call } = setup(listHandlers({
    "power-bi/10": (values) => values["path:reportId"] === "r-2" ? ownedByOther : completed({ id: "copy" }),
    "power-bi/12": () => completed(null),
  }));
  const pending = await start(goal(["power-bi/10", "power-bi/12"], "move every report from ABC to XYZ"), cloneDelete);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "records_failed");
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/10" || entry.id === "power-bi/12").map((entry) => [entry.id, entry.values["path:reportId"]]), [["power-bi/10", "r-1"], ["power-bi/12", "r-1"], ["power-bi/10", "r-2"], ["power-bi/10", "r-3"], ["power-bi/12", "r-3"]]);
  assert.deepEqual(done.items.map((item) => [item.item, item.outcomes.g1, item.outcomes.g2]), [["Sales", "completed", "completed"], ["Costs", "failed", "not_sent"], ["Margins", "completed", "completed"]]);
  assert.deepEqual(done.counts, { records: { completed: 2, failed: 1 }, steps: { g1: { completed: 2, failed: 1 }, g2: { completed: 2, not_sent: 1 } } });
  assert.deepEqual(done.not_completed[0].notes, ["Not sent, because an earlier step for this record did not complete."]);
  assert.equal(invoker.released.filter((entry) => entry === "power-bi/12").length, 3 + 2);
});

test("a call cancelled while a set's run works does not stop it: the run ends by itself, and no record is composed or sent twice", async () => {
  const corpus = planningCorpus();
  const cancelled = new AbortController();
  const invoker = fakeInvoker(deleteHandlers(["m-1"]));
  const send = invoker.send;
  invoker.send = async (entry, as) => {
    const outcome = await send(entry, as);
    if (entry.display.body?.["path:reportId"] === "m-1") cancelled.abort();
    return outcome;
  };
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {} });
  const plan = await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers: deleteAll }));
  const started = await runner.handle({ plan_sha256: plan.plan_sha256, goal: deleteGoal, answers: deleteAll }, context, signal);
  assert.equal(started.status, running);
  await runner.idle();
  const pending = await runner.handle({ run_id: started.run_id, status: true }, context, signal);
  assert.equal(pending.status, "needs_confirmation");
  const composedBefore = invoker.composed.length;
  const confirmed = await runner.handle({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest }, context, cancelled.signal);
  assert.deepEqual([confirmed.status, confirmed.wait_seconds], [running, runLimits.wait_seconds]);
  await runner.idle();
  assert.equal(cancelled.signal.aborted, true);
  const done = await runner.handle({ run_id: pending.run_id, status: true }, context, signal);
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "records_failed");
  assert.match(done.on_failure, /passed over/u);
  assert.deepEqual(invoker.composed.slice(composedBefore).map((entry) => [entry.id, entry.values["path:reportId"]]), manyReports.map(({ id }) => ["power-bi/12", id]));
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
});

test("a long-running operation that ends failed is passed over with the reason it reported", async () => {
  const ended = { status: "failed", sent: true, http_status: 200, result: { operation_error: { error_code: "OperationFailed", error_message: "The job ended in a failed state." } } };
  const { start, call } = setup(deleteHandlers(["m-2"], manyReports, ended));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.stop.reason, "records_failed");
  assert.deepEqual(done.not_completed, [{ item: "Report 2", id: "m-2", state: "failed", outcomes: { g1: "failed" }, failures: [{ step: "g1", http_status: 200, error_code: "OperationFailed", error_message: "The job ended in a failed state." }] }]);
});

test("a set sent as separate requests carries on past a refused request under the choice, and the confirmation says so", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": (values) => values["body:items"].includes("it-1") ? ownedByOther : completed(null) }));
  const pending = await start(goal(["fabric/3"], "move every report in ABC into Archive"), move);
  assert.match(pending.confirmation.separate_requests, /the later ones are not sent/u);
  assert.match(pending.confirmation.skip_failures.separate_requests, /2 separate requests of at most 2 each.*the later ones are still sent/u);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.stop.reason, "records_failed");
  assert.deepEqual(writes(invoker, "fabric/3").map((entry) => entry.values["body:items"]), [["it-1", "it-2"], ["it-4"]]);
  assert.deepEqual(done.counts.records, { failed: 1, completed: 1 });
});

test("a write to one record offers no choice to carry on", async () => {
  const { start, call } = setup(namedHandlers());
  const pending = await start(goal(["fabric/71"], "delete the mysql connection"), byType("mysql"));
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.skip_failures, undefined);
  assert.equal(pending.confirmation.on_failure, undefined);
  assert.equal(pending.confirmation.failure_question, undefined);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(done.counts, undefined);
});

test("the run tool describes the choice to carry on and the paged list of records that are not done", () => {
  const run = tools.tools.find((tool) => tool.name === "operation_run");
  assert.match(run.description, /present both choices in everyday English as part of the write approval/u);
  assert.match(run.description, /already specified what to do, repeat their choice/u);
  assert.match(run.description, /skip_failures digest only for an explicit choice/u);
  assert.deepEqual(run.input_schema.properties.read.properties.not_completed, { const: true });
});

const archiveNeed = "create a folder named Archive in workspace ABC and move every report in that workspace into it";
const archive = {
  "g1/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } },
  "g1/body:displayName": { from: "person", said: "a folder named Archive", value: "Archive" },
};
const archiveAll = { ...archive, "g2/body:items": { from: "person", said: "every report", set: { where: { type: "report" } } } };
const archiveEach = { ...archive, "g2/path_parameters:itemId": { from: "person", said: "every report", set: { where: { type: "report" } } } };
const pipelineNeed = "create a pipeline named Release and assign workspace ABC to its Test stage";
const release = {
  "g1/body:displayName": { from: "person", said: "a pipeline named Release", value: "Release" },
  "g2/body:workspaceId": { from: "person", said: "workspace ABC", match: { displayName: "ABC" } },
  "g2/path_parameters:stageId": { from: "person", said: "its Test stage", match: { displayName: "Test" } },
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
  const first = await start(goal(["fabric/6", "fabric/3"], archiveNeed), archiveAll);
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
  assert.ok(second.confirmation.stated.some((entry) => entry.said === "a folder named Archive"));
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
  const first = await start(goal(["fabric/6", "fabric/3"], archiveNeed), archiveAll);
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
  const first = await fine.start(goal(["fabric/6", "fabric/7"], archiveNeed), archiveEach);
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
  const one = await start(goal(["fabric/6", "fabric/7"], archiveNeed), archiveEach);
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
  const one = await start(goal(["fabric/6", "fabric/7"], archiveNeed), archiveEach);
  const two = await call({ run_id: one.run_id, confirm: one.confirmation.digest });
  const done = await call({ run_id: one.run_id, confirm: two.confirmation.skip_failures.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "records_failed");
  assert.deepEqual(done.items.map((item) => item.outcomes.g2), ["completed", "failed", "completed"]);
  assert.equal(writes(invoker, "fabric/6").length, 1);
  const failing = setup(archiveHandlers({ "fabric/6": () => refusedWrite }));
  const first = await failing.start(goal(["fabric/6", "fabric/7"], archiveNeed), archiveEach);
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
  const answers = { ...release, "g2/path_parameters:stageId": { from: "person", said: "every stage", set: "all" } };
  const first = await start(goal(["fabric/8", "fabric/10"], "Create Release and assign ABC to every returned stage"), answers);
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
  const first = await start(goal(["fabric/8", "fabric/10"], pipelineNeed), release);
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
  const answers = { ...release, "g2/path_parameters:stageId": { from: "person", said: "its Staging stage", match: { displayName: "Staging" } } };
  const first = await start(goal(["fabric/8", "fabric/10"], "create a pipeline named Release and assign workspace ABC to its Staging stage"), answers);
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
  await assert.rejects(call({ run_id: first.run_id, answers: { "g2/body:workspaceId": { from: "person", said: "workspace XYZ", match: { displayName: "XYZ" } } } }), { code: "run_answers_refused" });
  await assert.rejects(call({ run_id: first.run_id, answers: { "g2/path_parameters:stageId": { from: "client", said: "its Test stage", match: { displayName: "Test" } } } }), { code: "run_answers_refused" });
  await assert.rejects(call({ run_id: first.run_id, answers: { "g2/path_parameters:stageId": { from: "person", token } } }), { code: "run_answers_refused" });
  await assert.rejects(call({ run_id: first.run_id, answers: { "g2/path_parameters:stageId": { from: "person", said: "the Test one", token: "0".repeat(32) } } }), { code: "run_answers_refused" });
  const still = await call({ run_id: first.run_id, read: { items: true } });
  assert.equal(still.items[0].outcomes.g1, "completed");
  const second = await call({ run_id: first.run_id, answers: { "g2/path_parameters:stageId": { from: "person", said: "the Test one", token } } });
  assert.equal(second.status, "needs_confirmation");
  assert.equal(second.confirmation.writes[0].shown[0].body["path:stageId"], "st-test");
  assert.ok(second.confirmation.stated.some((entry) => entry.ref === "g2/path_parameters:stageId" && entry.said === "the Test one" && entry.chosen === "Test"));
  const done = await call({ run_id: first.run_id, confirm: second.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(writes(invoker, "fabric/8").length, 1);
  assert.equal(writes(invoker, "fabric/10")[0].values["path:stageId"], "st-test");
});

test("a unique similar workspace beyond the preview is suggested, and only the person's answer selects it", async () => {
  const ref = "g1/path_parameters:workspaceId";
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `ws-${i}`, displayName: `Workspace ${i}` }));
  many.push({ id: "ws-finance", displayName: "Finance Reporting" });
  for (const answer of [{ said: "Finance Reporting", match: { displayName: "Finance Reporting" } }, { said: "ws-finance", id: "ws-finance" }]) {
    const { start, call, invoker } = setup(listHandlers({ "fabric/1": () => completed({ value: many }), "fabric/2": () => completed({ value: [] }) }));
    const paused = await start(goal(["fabric/2"], "List items in Finance Reports"), { [ref]: { from: "person", said: "Finance Reports", match: { displayName: "Finance Reports" } } });
    assert.match(paused.questions[0].ask, /Did you mean Finance Reporting/u);
    assert.equal(writes(invoker, "fabric/2").length, 0);
    const done = await call({ run_id: paused.run_id, answers: { [ref]: { from: "person", ...answer } } });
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
    const first = await start(goal(["fabric/8", "fabric/10"], pipelineNeed), release);
    const request = { run_id: first.run_id };
    const asked = await call({ ...request, confirm: first.confirmation.digest });
    assert.equal(asked.status, "needs_answer");
    const all = await call({ ...request, read: { choices: true } });
    assert.equal(all.total, 23);
    const answer = (said, value) => call({ ...request, answers: { [ref]: { from: "person", said, ...value } } });
    if (mode !== "token") {
      const missing = await answer("row-absent", { id: "row-absent" });
      assert.equal(missing.status, "needs_answer");
      const duplicate = await answer("Shared", { match: { displayName: "Shared" } });
      assert.deepEqual(duplicate.questions[0].facts.candidates.map((entry) => entry.id), ["row-0", "row-1"]);
    }
    const picked = mode === "token" ? await answer("the last one", { token: all.candidates[20].token }) :
      mode === "id" ? await answer("row-20", { id: "row-20" }) : await answer("Row 20", { match: { displayName: "Row 20" } });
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
    const review = await start(goal(["fabric/3"], "move every report in ABC into Archive"), move);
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
  const first = await start(goal(["fabric/6", "fabric/3"], archiveNeed), archiveAll);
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
  const first = await start(goal(["fabric/6", "fabric/3"], archiveNeed), archiveAll);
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
  const review = await start(goal(["fabric/3"], "move every report in ABC into Archive"), move);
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
    const review = await start(goal(["fabric/3"], "move every report in ABC into Archive"), move);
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

const acceptedOnly = { status: "accepted", sent: true, http_status: 202 };
const threeReports = manyReports.slice(0, 3);

test("a set over a write the service only accepts sends every record and ends completed, with accepted counted and stated on each record", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => acceptedOnly }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(done.stop, undefined);
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1", "m-2"]);
  assert.deepEqual(done.counts, { records: { accepted: 3 }, steps: { g1: { accepted: 3 } } });
  assert.equal(done.not_completed, undefined);
  assert.equal(done.not_completed_count, undefined);
  assert.ok(done.items.every((item) => item.outcomes.g1 === "accepted" && /cannot see when it finishes/u.test(item.notes[0])));
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  assert.equal(deletedReports(invoker).length, 3);
});

test("accepted writes in a set behave the same under the choice to carry on", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => acceptedOnly }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1", "m-2"]);
  assert.deepEqual(done.counts.records, { accepted: 3 });
});

test("a later step that needs an accepted step to have finished is not sent for that record, and the run still reaches the next record", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/10": (values) => values["path:reportId"] === "r-2" ? completed({ id: "copy" }) : acceptedOnly, "power-bi/12": () => completed(null) }));
  const pending = await start(goal(["power-bi/10", "power-bi/12"], "move every report from ABC to XYZ"), cloneDelete);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/10" || entry.id === "power-bi/12").map((entry) => [entry.id, entry.values["path:reportId"]]), [["power-bi/10", "r-1"], ["power-bi/10", "r-2"], ["power-bi/12", "r-2"], ["power-bi/10", "r-3"]]);
  assert.deepEqual(done.items.map((item) => [item.item, item.outcomes.g1, item.outcomes.g2]), [["Sales", "accepted", "not_sent"], ["Costs", "completed", "completed"], ["Margins", "accepted", "not_sent"]]);
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "steps_after_accepted");
  assert.match(done.stop.detail, /^2 of 3 records have a later step that was not sent/u);
  assert.deepEqual(done.counts.records, { not_sent: 2, completed: 1 });
  assert.deepEqual(done.not_completed.map((entry) => [entry.item, entry.state]), [["Sales", "not_sent"], ["Margins", "not_sent"]]);
  assert.ok(done.not_completed[0].notes.some((note) => /only accepted by the service/u.test(note)));
  assert.equal(invoker.released.filter((id) => id === "power-bi/12").length, 3 + 1);
});

test("an uncertain outcome between accepted writes still stops the run", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": (values) => values["path:reportId"] === "m-1" ? { status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } } : acceptedOnly }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "uncertain");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
  assert.deepEqual(done.counts.records, { accepted: 1, uncertain: 1, not_sent: 1 });
});

test("a write in a set that is left in progress with nothing to follow still stops the run", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => ({ status: "in_progress", sent: true, http_status: 202 }) }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "in_progress");
  assert.deepEqual(deletedReports(invoker), ["m-0"]);
});

const lakes = [
  { id: "lk-1", displayName: "C12_Lake", type: "Lakehouse" },
  { id: "lk-2", displayName: "C12_Lake", type: "SemanticModel" },
  { id: "lk-3", displayName: "Other", type: "Report" },
];
const moveLakes = { ...abc, "g1/path_parameters:itemId": { from: "person", said: "everything named C12_Lake", set: { where: { displayName: "C12_Lake" } } } };

test("two records of a set with the same name are told apart by the member that differs, in the targets, the items and the records not done", async () => {
  const { start, call } = setup(listHandlers({ "fabric/2": () => completed({ value: lakes }), "fabric/7": (values) => values["path:itemId"] === "lk-2" ? ownedByOther : completed(null) }));
  const pending = await start(goal(["fabric/7"], "move everything named C12_Lake in workspace ABC"), moveLakes);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(pending.confirmation.set.targets, [{ name: "C12_Lake", id: "lk-1", show: { type: "Lakehouse" } }, { name: "C12_Lake", id: "lk-2", show: { type: "SemanticModel" } }]);
  assert.equal(pending.confirmation.set.targets_listed, undefined);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual(done.items.map((item) => [item.item, item.id, item.show.type]), [["C12_Lake", "lk-1", "Lakehouse"], ["C12_Lake", "lk-2", "SemanticModel"]]);
  assert.deepEqual(done.not_completed.map((entry) => [entry.item, entry.id, entry.show.type]), [["C12_Lake", "lk-2", "SemanticModel"]]);
  const page = await call({ run_id: pending.run_id, read: { not_completed: true } });
  assert.equal(page.not_completed[0].show.type, "SemanticModel");
});

test("the confirmation of a write to one looked-up record names that record beside the request", async () => {
  const { start } = setup(namedHandlers());
  const pending = await start(goal(["fabric/71"], "delete the mysql connection"), byType("mysql"));
  assert.equal(pending.confirmation.set, undefined);
  assert.deepEqual(pending.confirmation.targets, [{ for: connectionRef, list: "/v1/connections", name: "CTU TPCDS", id: "n-1", show: { "connectionDetails.type": "MySql" } }]);
});

test("a selected record without a name is marked with the field its text came from, and the set counts such records", async () => {
  const { start } = setup(namedHandlers());
  const said = "every connection except the SharePoint ones";
  const pending = await start(goal(["fabric/71"], said), { [connectionRef]: { from: "person", said, set: { where: { "connectionDetails.type": { none_of: ["SharePoint"] } } } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  const targets = pending.confirmation.set.targets;
  assert.deepEqual(targets.map((target) => [target.name, target.no_name ?? false, target.named_by]), [["CTU TPCDS", false, undefined], ["https://one.example/a", true, "connectionDetails.path"], ["https://one.example/b", true, "connectionDetails.path"], ["Archive", false, undefined]]);
  assert.equal(targets[1].show["connectionDetails.type"], "AzureBlobs");
  assert.match(pending.confirmation.set.unnamed, /^2 of the 4 selected records have no name/u);
  assert.match(pending.confirmation.set.conditions_read_as[0], /0 of the 4 selected records have no value for it\.$/u);
  const step = pending.steps.find((entry) => entry.step === connectionRef);
  assert.deepEqual(step.names, ["CTU TPCDS", "https://one.example/a", "https://one.example/b", "Archive"]);
  assert.deepEqual([step.no_name_count, step.no_name], [2, [{ name: "https://one.example/a", named_by: "connectionDetails.path" }, { name: "https://one.example/b", named_by: "connectionDetails.path" }]]);
  assert.match(step.no_name_says, /^2 of the 4 records listed in names have no name/u);
});

test("the records a read goal lists are marked the same way when they have no name, and a list whose records all have names is not marked", async () => {
  const { start } = setup(namedHandlers());
  const listed = await start(goal(["fabric/70"], "list the connections"), {});
  assert.equal(listed.status, "completed", JSON.stringify(listed.stop));
  const named = setup(listHandlers());
  const plain = await named.start(goal(["fabric/2"], "what is in workspace ABC"), abc);
  for (const step of plain.steps) assert.equal(step.no_name, undefined);
});

test("every form of a set condition is read back as a sentence in the confirmation", async () => {
  const said = async (where, words) => (await chosen(where, words)).pending.confirmation.set.conditions_read_as;
  assert.deepEqual(await said({ [lastUsed]: { before: "2026-01-01" } }), [`${lastUsed} is earlier than 2026-01-01T00:00:00.000Z, when the day "2026-01-01" begins in UTC. A record without a value that can be read is not selected.`]);
  assert.deepEqual(await said({ [lastUsed]: { after: "2026-01-01" } }), [`${lastUsed} is 2026-01-02T00:00:00.000Z or later, which is after the whole day "2026-01-01" in UTC. A record without a value that can be read is not selected.`]);
  assert.deepEqual(await said({ [lastUsed]: { after: "2025-12-31T00:00:00+02:00", before: "2026-01-01T12:00:00Z" } }), [`${lastUsed} is later than 2025-12-30T22:00:00.000Z (stated as "2025-12-31T00:00:00+02:00"). A value equal to it is not selected. ${lastUsed} is earlier than 2026-01-01T12:00:00.000Z (stated as "2026-01-01T12:00:00Z"). A value equal to it is not selected. A record without a value that can be read is not selected.`]);
  assert.deepEqual(await said({ [lastUsed]: { absent: true } }, "never used"), [`${lastUsed} has no value. Only records without it are selected. 2 of the 2 selected records have no value for it.`]);
  assert.deepEqual(await said({ [lastUsed]: { before: "2026-01-01", or_absent: true } }), [`${lastUsed} is earlier than 2026-01-01T00:00:00.000Z, when the day "2026-01-01" begins in UTC. A record without a value is selected as well. 2 of the 6 selected records have no value for it.`]);
  assert.deepEqual(await said({ usageCount: { above: 0, below: 5 } }, "used 1 to 4 times"), ["usageCount is above 0; a value equal to it is not selected. usageCount is below 5; a value equal to it is not selected. A record without a value that can be read is not selected."]);
  assert.deepEqual(await said({ "bindings[].boundDateTime": { before: "2025-01-01" } }, "bound before 2025"), ['at least one element of bindings[].boundDateTime is earlier than 2025-01-01T00:00:00.000Z, when the day "2025-01-01" begins in UTC. A record without a value that can be read is not selected.']);
  assert.deepEqual(await said({ displayName: "old" }, "the connection named old"), ['displayName equals "old" as a whole text, ignoring case and outer spaces; a part of a text does not match. A record without it is not selected.']);
});

test("a fixed value, a looked-up record and a child-list condition are read back as sentences too", async () => {
  const fixed = await itemsBy("every report", { type: "report" });
  assert.deepEqual(fixed.view.confirmation.set.conditions_read_as, ['type is exactly "Report". A record without it is not selected.']);
  const inFolder = await itemsBy("everything in folder Archive", { folderId: { match: { displayName: "Archive" } } });
  assert.deepEqual(inFolder.view.confirmation.set.conditions_read_as, ["folderId is Archive (ID f-2). A record without it is not selected."]);
  const { start } = setup(refreshHandlers());
  const pending = await start(refreshGoal, failedRefresh);
  assert.deepEqual(pending.confirmation.set.conditions_read_as, ['at least one record of Datasets_GetRefreshHistoryInGroup (power-bi/183) read for the record meets all of this: status equals "Failed" as a whole text, ignoring case and outer spaces; a part of a text does not match. A record without it is not selected. It does not mean the latest record of that list.']);
});

test("a list of names cut at the limit says how many are listed", async () => {
  const many = Array.from({ length: runLimits.max_names + 5 }, (_, index) => ({ id: `q-${index}`, name: `Report ${index}` }));
  const { start } = setup(listHandlers({ "power-bi/11": () => completed({ value: many }), "power-bi/12": () => completed(null) }));
  const pending = await start(deleteGoal, deleteAll);
  const step = pending.steps.find((entry) => entry.step === "g1/path_parameters:reportId");
  assert.deepEqual([step.selected, step.names.length, step.names_listed], [many.length, runLimits.max_names, runLimits.max_names]);
  assert.deepEqual([pending.confirmation.set.count, pending.confirmation.set.targets.length, pending.confirmation.set.targets_listed], [many.length, runLimits.max_names, runLimits.max_names]);
});

test("a request that cannot be composed stops with the record's name and each violation in words, and keeps the raw violations as facts", async () => {
  const error = { code: "invalid_input", violations: [{ key: "path:reportId", path: "path:reportId", code: "constraint_violated", bound: "format" }, { key: "body:name", path: "body:name", code: "missing_required" }] };
  const { start } = setup({ ...listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => completed(null) }), refuseCompose: (id, values) => id === "power-bi/12" && values["path:reportId"] === "m-1" ? error : false });
  const stopped = await start(deleteGoal, deleteAll);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "compose_refused");
  assert.equal(stopped.stop.detail, "The request for power-bi/12 could not be composed for Report 1: path:reportId does not have the format its contract asks for. body:name is required and has no value.");
  assert.deepEqual(stopped.stop.facts, { operation: "power-bi/12", record: "Report 1", error });
  const plain = setup({ ...listHandlers(), refuseCompose: (id) => id === "fabric/20" });
  const single = await plain.start(goal(["fabric/20"], "create workspace Lab"), { "g1/body:displayName": { from: "person", said: "workspace Lab", value: "Lab" } });
  assert.equal(single.stop.detail, "The request for fabric/20 could not be composed: the composer answered invalid_input.");
});

test("an excluded value no record has says the set would be the records that meet the other conditions, and lists their values first", async () => {
  const alone = await connectionsBy("delete every connection except the Oracle ones", { "connectionDetails.type": { none_of: ["Oracle"] } });
  assert.match(alone.view.stop.detail, /the set would be every record\. Nothing was sent/u);
  const beside = await connectionsBy("delete every connection named Lake except the Oracle ones", { "connectionDetails.type": { none_of: ["Oracle"] }, displayName: "Lake" });
  assert.equal(beside.view.stop.reason, "exclusion_unmatched");
  assert.match(beside.view.stop.detail, /the set would be the 1 records that meet the other stated conditions\. Nothing was sent/u);
  assert.match(beside.view.stop.detail, /Values of connectionDetails\.type in the list: AzureDataLakeStorage, /u);
});

test("an empty set from a plain value that records hold inside a longer text says so, counts them and lists their values first", async () => {
  const part = await workspacesBy("delete every workspace whose name contains Test", { displayName: "Test" });
  assert.equal(part.view.stop.reason, "empty_set");
  const holding = named.filter((workspace) => typeof workspace.displayName === "string" && workspace.displayName.normalize("NFC").toLowerCase().includes("test")).length;
  assert.ok(holding > 0);
  assert.match(part.view.stop.detail, new RegExp(`Records read whose displayName contains "Test" inside a longer text: ${holding}\\. A plain value is compared with the whole text, so none of them was selected\\. If the person meant part of the text, state the condition as contains, starts_with or ends_with`, "u"));
  const nothing = await workspacesBy("delete the workspace named Zebra", { displayName: "Zebra" });
  assert.doesNotMatch(nothing.view.stop.detail, /inside a longer text/u);
});

test("a run without a set leaves out the empty item name, and a set confirmation before any write lists targets but not items", async () => {
  const { start, call } = setup(namedHandlers());
  const pending = await start(goal(["fabric/71"], "delete the mysql connection"), byType("mysql"));
  assert.equal("item" in pending.confirmation.writes[0].shown[0], false);
  assert.equal("item" in pending.outcome, false);
  const set = setup(deleteHandlers([]));
  const waiting = await set.start(deleteGoal, deleteAll);
  assert.equal(waiting.items, undefined);
  assert.equal(waiting.item_count, manyReports.length);
  assert.equal(waiting.confirmation.set.targets.length, manyReports.length);
  assert.equal(waiting.confirmation.writes[0].shown[0].item, "Report 0");
  const done = await set.call({ run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.items.length, manyReports.length);
  const held = await call({ run_id: pending.run_id, read: { items: true } });
  assert.equal(held.total, 1);
});

test("the reads a child-list condition makes are counted on its step and the records it read can be paged", async () => {
  const { start, call } = setup(refreshHandlers());
  const pending = await start(refreshGoal, failedRefresh);
  const child = pending.steps.find((step) => step.role === "child_list");
  assert.deepEqual([child.operation, child.reads, child.parents_read, child.parents_matched, child.records_read], ["power-bi/183", 4, 4, 2, Object.values(refreshes).flat().length]);
  const read = await call({ run_id: pending.run_id, read: { step: child.step, records_read: true, limit: 2 } });
  assert.deepEqual([read.total, read.records.length, read.records_read], [Object.values(refreshes).flat().length, 2, true]);
  const selected = await call({ run_id: pending.run_id, read: { step: "g1/path_parameters:datasetId" } });
  assert.deepEqual(selected.records.map((record) => record.id), ["d-sales", "d-margins"]);
  const all = await call({ run_id: pending.run_id, read: { step: "g1/path_parameters:datasetId", records_read: true } });
  assert.deepEqual(all.records.map((record) => record.id), ["d-sales", "d-costs", "d-new", "d-margins"]);
  const again = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(again.steps.find((step) => step.role === "child_list").reads, 4);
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
  const first = await start(goal(["fabric/6", "fabric/3"], archiveNeed), archiveAll);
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

const builtIn = [{ id: "c-0", displayName: "Starter", connectivityType: "PersonalCloud", connectionDetails: { type: "Built" } }, ...connectionRecords];
const removeEvery = { "g1/path_parameters:connectionId": { from: "person", said: "every PersonalCloud connection", set: { where: { connectivityType: "PersonalCloud" } } } };

test("a record the operation does not take is left out of a set and named under excluded with the reason, and nothing is sent for it", async () => {
  const { invoker, start, call } = setup(connectionHandlers({ "fabric/70": () => completed({ value: builtIn }), "fabric/26": () => completed(null) }));
  const pending = await start(goal(["fabric/26"], "remove every personal connection"), removeEvery);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.name), ["Blob", "Site", "Page"]);
  assert.deepEqual(pending.confirmation.set.excluded, [{ says: 'Records left out because the operation does not take records whose id is one of ["c-0"]: Starter. Why: A test showed the service answers success for the built-in connection and removes nothing.', count: 1, names: ["Starter"] }]);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/26").map((entry) => entry.values["path:connectionId"]), ["c-1", "c-2", "c-4"]);
});

test("a record the operation does not take stops the run when the person names it, by name or by a chosen candidate, and a set of only such records is empty", async () => {
  const handlers = () => connectionHandlers({ "fabric/70": () => completed({ value: builtIn }), "fabric/26": () => completed(null) });
  const named = setup(handlers());
  const stopped = await named.start(goal(["fabric/26"], "remove the Starter connection"), { "g1/path_parameters:connectionId": { from: "person", said: "the Starter connection", match: { displayName: "Starter" } } });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "element_requirement");
  assert.equal(stopped.stop.detail, 'The operation does not take records whose id is one of ["c-0"]; this named record is one: Starter. Why: A test showed the service answers success for the built-in connection and removes nothing. Nothing was sent.');
  assert.equal(stopped.confirmation, undefined);
  assert.equal(writes(named.invoker, "fabric/26").length, 0);
  const only = setup(handlers());
  const said = "every connection of type Built";
  const empty = await only.start(goal(["fabric/26"], said), { "g1/path_parameters:connectionId": { from: "person", said, set: { where: { "connectionDetails.type": "Built" } } } });
  assert.equal(empty.stop.reason, "empty_set");
  assert.match(empty.stop.detail, /Records left out because the operation does not take records whose id is one of \["c-0"\]: Starter\. Why: A test showed/u);
  assert.equal(writes(only.invoker, "fabric/26").length, 0);
  const fine = setup(handlers());
  const allowed = await fine.start(goal(["fabric/26"], "remove the Blob connection"), { "g1/path_parameters:connectionId": { from: "person", said: "the Blob connection", match: { displayName: "Blob" } } });
  assert.equal(allowed.status, "needs_confirmation");
});

test("a confirmation shows a few requests in full with each target's ID and says how to page the rest, and discarding a large set returns a short reply", async () => {
  const many = Array.from({ length: 200 }, (_, index) => ({ id: `big-${index}`, name: `Report ${index}` }));
  const { start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: many }), "power-bi/12": () => completed(null) }));
  const pending = await start(deleteGoal, deleteAll);
  const write = pending.confirmation.writes[0];
  assert.deepEqual([write.requests, write.shown.length, write.shown_count], [200, runLimits.max_shown_writes, runLimits.max_shown_writes]);
  assert.deepEqual(write.shown.map((entry) => [entry.item, entry.id]), Array.from({ length: runLimits.max_shown_writes }, (_, index) => [`Report ${index}`, `big-${index}`]));
  assert.match(write.rest, /read \{"confirmation": true\}/u);
  assert.equal(pending.confirmation.set.targets.length, runLimits.max_names);
  const page = await call({ run_id: pending.run_id, read: { confirmation: true, offset: 150, limit: 100 } });
  assert.deepEqual([page.total, page.writes.length, page.writes[0].id], [200, 50, "big-150"]);
  assert.ok(JSON.stringify(pending).length < 14000, String(JSON.stringify(pending).length));
  const dropped = await call({ run_id: pending.run_id, discard: true });
  assert.ok(JSON.stringify(dropped).length < 700, JSON.stringify(dropped));
  assert.deepEqual([dropped.released, dropped.record_count, dropped.items, dropped.not_completed], [200, 200, undefined, undefined]);
});

test("the sentence about a failed read carries the first line of the service's message up to the limit, and the whole message stays in the facts", async () => {
  const long = `The item could not be read.\n   at Microsoft.Stack.Frame()\n${"   at Another.Frame()\n".repeat(40)}`;
  const { start } = setup({ "fabric/1": () => ({ status: "failed", sent: true, http_status: 500, error: { code: "api_error_response", http_status: 500, error_code: "InternalError", error_message: long } }) });
  const stopped = await start(goal(["fabric/2"], "what is in workspace ABC"), abc);
  assert.equal(stopped.stop.detail, "Reading fabric/1 failed: HTTP 500, code InternalError: The item could not be read.");
  assert.equal(stopped.stop.facts.message, long);
  const wordy = setup({ "fabric/1": () => ({ status: "failed", sent: true, http_status: 500, error: { code: "api_error_response", http_status: 500, error_code: "InternalError", error_message: "x".repeat(900) } }) });
  const cut = await wordy.start(goal(["fabric/2"], "what is in workspace ABC"), abc);
  assert.ok(cut.stop.detail.length < runLimits.max_message_length + 80 && cut.stop.detail.endsWith(" …."), cut.stop.detail.slice(-20));
});

test("the records a child list read are paged with the parent each was read under", async () => {
  const { start, call } = setup(refreshHandlers());
  const pending = await start(refreshGoal, failedRefresh);
  const child = pending.steps.find((step) => step.role === "child_list");
  const read = await call({ run_id: pending.run_id, read: { step: child.step, records_read: true } });
  assert.equal(read.parents, undefined);
  assert.deepEqual(read.records.slice(0, 3).map((entry) => entry.parent), [{ name: "Sales", id: "d-sales" }, { name: "Sales", id: "d-sales" }, { name: "Costs", id: "d-costs" }]);
  assert.ok(read.records.every((entry) => typeof entry.record.status === "string"));
  const second = await call({ run_id: pending.run_id, read: { step: child.step, records_read: true, offset: 2, limit: 1 } });
  assert.deepEqual(second.records.map((entry) => entry.parent), [{ name: "Costs", id: "d-costs" }]);
  assert.match(read.records_say, /Each entry holds record, as the list returned it, and parent/u);
  assert.deepEqual(pending.confirmation.set.targets.map((target) => [target.name, target.matched_in[0].count, target.matched_in[0].records[0].status.toLowerCase()]), [["Sales", 1, "failed"], ["Margins", 1, "failed"]]);
});

const answered = (status, code) => ({ status: "failed", sent: true, http_status: status, error: { code: "api_error_response", http_status: status, error_code: code, error_message: `${code}.` } });
const everyAssignment = (said) => ({ ...everyWorkspace, ...assignments(said, { "principal.userDetails.userPrincipalName": "kelly@example.com" }) });

test("an outer record that no longer exists when its inner list is read contributes nothing and is named as gone; any other answer still stops the run", async () => {
  const said = `${kellySaid} of every workspace`;
  const gone = setup(roleHandlers({ "fabric/75": (values) => values["path:workspaceId"] === "ws-xyz" ? answered(404, "WorkspaceNotFound") : completed({ value: roleAssignments[values["path:workspaceId"]] ?? [] }) }));
  const pending = await gone.start(removeGoal(said), everyAssignment(said));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(pending.confirmation.set.groups.map((group) => group.name), ["ABC", "Dup"]);
  assert.deepEqual(pending.confirmation.set.gone, { says: "1 records of the outer list no longer existed when their own list was read, so they contribute nothing: XYZ.", count: 1, records: [{ name: "XYZ", id: "ws-xyz", list: "/v1/workspaces/{workspaceId}/roleAssignments", http_status: 404, error_code: "WorkspaceNotFound" }] });
  assert.equal(assignmentReads(gone.invoker).length, workspaces.length);
  const done = await gone.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(gone.invoker), [["ws-abc", "ra-1"], ["ws-dup-1", "ra-6"]]);
  const refused = setup(roleHandlers({ "fabric/75": (values) => values["path:workspaceId"] === "ws-xyz" ? answered(403, "InsufficientPrivileges") : completed({ value: roleAssignments[values["path:workspaceId"]] ?? [] }) }));
  const stopped = await refused.start(removeGoal(said), everyAssignment(said));
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "failed");
  assert.match(stopped.stop.detail, /named XYZ/u);
  assert.equal(deleted(refused.invoker).length, 0);
  const all = setup(roleHandlers({ "fabric/75": () => answered(404, "WorkspaceNotFound") }));
  const empty = await all.start(removeGoal(said), everyAssignment(said));
  assert.equal(empty.stop.reason, "empty_set");
  assert.match(empty.stop.detail, /4 records of the outer list no longer existed/u);
});

test("a parent whose child list answers that it no longer exists is not selected and is named as gone, and another failure of that read stops the run", async () => {
  const gone = setup(refreshHandlers({ "power-bi/183": (values) => values["path:datasetId"] === "d-costs" ? answered(404, "ItemNotFound") : completed({ value: refreshes[values["path:datasetId"]] ?? [] }) }));
  const pending = await gone.start(refreshGoal, failedRefresh);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(names(pending), ["Sales", "Margins"]);
  assert.deepEqual(pending.confirmation.set.gone.records.map((entry) => [entry.name, entry.http_status]), [["Costs", 404]]);
  const failing = setup(refreshHandlers({ "power-bi/183": (values) => values["path:datasetId"] === "d-costs" ? answered(500, "InternalError") : completed({ value: refreshes[values["path:datasetId"]] ?? [] }) }));
  const stopped = await failing.start(refreshGoal, failedRefresh);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "failed");
});

const forms = [
  ["2025-06-01T10:00:00Z", true], ["2025-06-01T10:00:00.123Z", true], ["2025-06-01T10:00:00.1234567Z", true], ["2025-06-01T12:00:00+02:00", true], ["2025-06-01", true], ["2025-06-01T10:00:00", true],
  [1748772000, false], [1748772000000, false], ["/Date(1748772000000)/", false], ["6/1/2025 10:00:00 AM", false], ["June 1, 2025", false], ["", false], ["01.06.2025", false],
];

test("a date in any ISO form is compared, and a value in any other form is never selected by a bound, by absent or by or_absent, and is counted with an example", async () => {
  const records = forms.map(([value], index) => used(`f-${index}`, `Form ${index}`, value));
  const pick = async (where) => {
    const { start } = setup(connectionHandlers({ "fabric/70": () => completed({ value: [...records, used("f-none", "None", null)] }) }));
    return start(goal(["fabric/71"], "delete every connection not used since 2026"), { "g1/path_parameters:connectionId": { from: "person", said: "every connection not used since 2026", set: { where } } });
  };
  const readableNames = forms.flatMap(([, readable], index) => readable ? [`Form ${index}`] : []);
  const unreadable = forms.filter(([, readable]) => !readable).length;
  const before = await pick({ [lastUsed]: { before: "2026-01-01" } });
  assert.deepEqual(names(before), readableNames);
  assert.deepEqual(before.confirmation.set.unreadable, [{ says: `${unreadable} of the ${forms.length} records that have a value for ${lastUsed} hold one that cannot be read as dates (for example 1748772000). Those records were not selected, and they are not counted as having no value.`, member: lastUsed, count: unreadable, example: 1748772000 }]);
  assert.deepEqual(names(await pick({ [lastUsed]: { after: "2020-01-01" } })), readableNames);
  assert.deepEqual(names(await pick({ [lastUsed]: { absent: true } })), ["None"]);
  assert.deepEqual(names(await pick({ [lastUsed]: { before: "2026-01-01", or_absent: true } })), [...readableNames, "None"]);
  const none = await pick({ [lastUsed]: { before: "2000-01-01" } });
  assert.equal(none.stop.reason, "empty_set");
  assert.match(none.stop.detail, new RegExp(`${unreadable} of the ${forms.length} records that have a value for`, "u"));
});

test("when every value of a date or number field is in a form that cannot be compared, the run stops and says so with an example instead of selecting nothing or everything", async () => {
  const records = [used("u-1", "One", "/Date(1748772000000)/", { usageCount: "many" }), used("u-2", "Two", "6/1/2025 10:00:00 AM", { usageCount: "a few" }), used("u-3", "Three", null, { usageCount: null })];
  const pick = async (where, said) => {
    const { invoker, start } = setup(connectionHandlers({ "fabric/70": () => completed({ value: records }) }));
    return { invoker, view: await start(goal(["fabric/71"], said), { "g1/path_parameters:connectionId": { from: "person", said, set: { where } } }) };
  };
  for (const where of [{ [lastUsed]: { before: "2026-01-01" } }, { [lastUsed]: { before: "2026-01-01", or_absent: true } }, { [lastUsed]: { absent: true } }]) {
    const { invoker, view } = await pick(where, "every connection not used since 2026");
    assert.equal(view.status, "stopped");
    assert.equal(view.stop.reason, "values_unreadable", JSON.stringify(where));
    assert.equal(view.stop.detail, `The values of ${lastUsed} in /v1/connections are not dates this server can compare: all 2 records that have one hold a value like "/Date(1748772000000)/". Nothing was selected and nothing was sent. The condition cannot be used on this list; select the records another way.`);
    assert.equal(writes(invoker, "fabric/71").length, 0);
  }
  const number = await pick({ usageCount: { above: 3 } }, "used more than 3 times");
  assert.equal(number.view.stop.reason, "values_unreadable");
  assert.match(number.view.stop.detail, /are not numbers this server can compare: all 2 records that have one hold a value like "many"/u);
});

test("a large once-only stage grants no dependent sends before the complete second review is approved", async () => {
  const records = Array.from({ length: largeSet + 13 }, (_, index) => ({ id: `it-${index}`, displayName: `Report ${index}`, type: "Report" }));
  const { invoker, start, call } = setup(archiveHandlers({ "fabric/2": () => completed({ value: records }) }));
  const first = await start(goal(["fabric/6", "fabric/3"], archiveNeed), archiveAll);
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
  const first = await start(goal(["fabric/6", "fabric/3"], archiveNeed), archiveAll);
  const stopped = await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.deepEqual([stopped.status, stopped.stop.reason, stopped.stop.facts.operation, stopped.confirmation], ["stopped", "compose_refused", "fabric/3", undefined]);
  assert.equal(writes(invoker, "fabric/6").length, 1);
  assert.deepEqual(writes(invoker, "fabric/3"), []);
  await assert.rejects(call({ run_id: first.run_id, confirm: first.confirmation.digest }), { code: "confirmation_mismatch" });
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
  const pending = await continuePaused(call, await start(goal(["fabric/3"], "move every report"), move));
  assert.equal(pending.status, "needs_confirmation");
  const run_id = pending.run_id;
  await assert.rejects(call({ run_id, answers: { "g1/body:items": { from: "person", said: "choose some", set: {} } } }));
  assert.deepEqual(writes(invoker, "fabric/3"), []);
  const ambiguous = await call({ run_id, answers: { "g1/path_parameters:workspaceId": { from: "person", said: "workspace dup", match: { displayName: "dup" } } } });
  assert.deepEqual([ambiguous.status, ambiguous.confirmation], ["needs_answer", undefined]);
  await assert.rejects(call({ run_id, confirm: pending.confirmation.digest }), { code: "confirmation_mismatch" });
  const withdrawn = await call({ run_id, answers: {
    ...abc,
    "g1/body:items": { from: "person", said: "only lakehouses", set: { where: { type: "lakehouse" } } },
  } });
  assert.deepEqual([withdrawn.status, withdrawn.stop.reason, withdrawn.confirmation], ["stopped", "empty_set", undefined]);
  assert.deepEqual(writes(invoker, "fabric/3"), []);
});

test("an uncertain record attempt in a large set cannot replay", async () => {
  const boundary = largeSet;
  const records = Array.from({ length: boundary + 5 }, (_, index) => ({ id: `u-${index}`, name: `Report ${index}` }));
  const uncertain = { status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } };
  const { invoker, start, call } = setup(deleteHandlers([records[boundary].id], records, uncertain));
  const pending = await continuePaused(call, await start(deleteGoal, deleteAll));
  const stopped = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.deepEqual([stopped.status, stopped.stop.reason], ["stopped", "uncertain"]);
  assert.deepEqual(stopped.counts.records, { completed: boundary, uncertain: 1, not_sent: 4 });
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest }), { code: "confirmation_mismatch" });
  const another = await continuePaused(call, await start(deleteGoal, deleteAll));
  assert.deepEqual([another.status, another.stop.reason], ["stopped", "uncertain_earlier"]);
  assert.deepEqual(deletedReports(invoker), records.slice(0, boundary + 1).map(({ id }) => id));
});

test("an empty read selection does not block review of an independent write selection", async () => {
  const { start, call, invoker } = setup({ ...deleteHandlers([]), ...namedHandlers([]) });
  const goal = { operations: ["fabric/72", "power-bi/12"], need: { said: "Read every connection and delete every report in ABC" } };
  const answers = {
    "g1/path_parameters:connectionId": { from: "person", said: "every connection", set: "all" },
    "g2/path_parameters:groupId": deleteAll["g1/path_parameters:groupId"],
    "g2/path_parameters:reportId": deleteAll["g1/path_parameters:reportId"],
  };
  const waiting = await start(goal, answers);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.stop));
  assert.deepEqual(waiting.confirmation.sets.map((set) => set.count), [0, manyReports.length]);
  assert.deepEqual(deletedReports(invoker), []);
  const done = await call({ run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
});
