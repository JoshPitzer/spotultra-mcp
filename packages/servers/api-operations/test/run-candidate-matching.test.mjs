import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { completed, connectionHandlers, listHandlers, namedConnections, workspaces } from "./fixtures/chains.mjs";
import { setup, goal, writes } from "./support/run-scenarios.mjs";

const runLimits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));

const abc = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

const move = {
  ...abc,
  "g1/body:items": { set: { where: { type: "report" } } },
  "g1/body:targetFolderId": { match: { displayName: "Archive" } },
};

const connectionRef = "g1/path_parameters:connectionId";

const namedHandlers = (records = namedConnections) => connectionHandlers({ "fabric/70": () => completed({ value: records }) });

const byType = (type) => ({ [connectionRef]: { match: { "connectionDetails.type": type } } });

test("a name that matches nothing or several stops with a question and the person's chosen candidate resumes the run", async () => {
  const none = setup(listHandlers());
  const missing = await none.start(goal(["fabric/2"]), { "g1/path_parameters:workspaceId": { match: { displayName: "Nope" } } });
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
  const picked = await none.call({ run_id: missing.run_id, answers: { "g1/path_parameters:workspaceId": { token: forms.candidates[1].token } } });
  assert.equal(picked.status, "completed");
  assert.equal(none.invoker.sent.at(-1).values["path:workspaceId"], "ws-xyz");
  const several = setup(listHandlers());
  const ambiguous = await several.start(goal(["fabric/2"]), { "g1/path_parameters:workspaceId": { match: { displayName: "dup" } } });
  assert.equal(ambiguous.status, "needs_answer");
  assert.equal(ambiguous.questions[0].ask, "Several records of /v1/workspaces (fabric/1) have displayName \"dup\". The person must choose one.");
  assert.equal(ambiguous.questions[0].facts.candidates_are, "matching_records");
  const candidates = ambiguous.questions[0].facts.candidates;
  assert.deepEqual(candidates.map((candidate) => candidate.name), ["Dup", "dup"]);
  const chosen = await several.call({ run_id: ambiguous.run_id, answers: { "g1/path_parameters:workspaceId": { token: candidates[1].token } } });
  assert.equal(chosen.status, "completed");
  assert.equal(several.invoker.sent.at(-1).values["path:workspaceId"], "ws-dup-2");
});

test("a record named by a field other than its name is selected when exactly one record has the value, and the write waits for confirmation", async () => {
  const { invoker, start, call } = setup(namedHandlers());
  const pending = await start(goal(["fabric/71"]), byType("mysql"));
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/70"]);
  assert.deepEqual(pending.steps.find((step) => step.step === connectionRef).names, ["CTU TPCDS"]);
  assert.ok(pending.stated.some((entry) => entry.ref === connectionRef));
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/71").map((entry) => entry.values["path:connectionId"]), ["n-1"]);
});

test("a field several records share stops with those records as candidates, each told apart by the fields a record can be named by, and never picks", async () => {
  const { invoker, start, call } = setup(namedHandlers());
  const asked = await start(goal(["fabric/71"]), byType("AzureBlobs"));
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
  const pending = await call({ run_id: asked.run_id, answers: { [connectionRef]: { token: forms.candidates[1].token } } });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(writes(invoker, "fabric/71").length, 0);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/71").map((entry) => entry.values["path:connectionId"]), ["n-3"]);
});

test("every record a pending write acts on is among the confirmation's targets, however it was chosen: by a name, by its ID, by a candidate's token or by a condition", async () => {
  const targetOf = (pending) => [...(pending.confirmation.targets ?? []), ...(pending.confirmation.set?.targets ?? [])].map((target) => [target.name, target.id]);
  const named = setup(namedHandlers());
  const byName = await named.start(goal(["fabric/71"]), { [connectionRef]: { match: { displayName: "Archive" } } });
  assert.deepEqual(targetOf(byName), [["Archive", "n-4"]]);
  const stated = setup(namedHandlers());
  const byId = await stated.start(goal(["fabric/71"]), { [connectionRef]: { id: "n-4" } });
  assert.deepEqual(targetOf(byId), [["Archive", "n-4"]]);
  const asking = setup(namedHandlers());
  const asked = await asking.start(goal(["fabric/71"]), byType("AzureBlobs"));
  const candidate = asked.questions[0].facts.candidates[2];
  const byToken = await asking.call({ run_id: asked.run_id, answers: { [connectionRef]: { token: candidate.token } } });
  assert.equal(byToken.status, "needs_confirmation");
  assert.deepEqual(targetOf(byToken), [["Archive", "n-4"]]);
  assert.equal(byToken.confirmation.targets[0].chosen, true);
  assert.equal(byToken.confirmation.targets[0].list, "/v1/connections");
  const several = setup(namedHandlers());
  const bySet = await several.start(goal(["fabric/71"]), { [connectionRef]: { set: { where: { displayName: "Archive" } } } });
  assert.equal(bySet.status, "needs_confirmation", JSON.stringify(bySet.stop));
  assert.deepEqual(targetOf(bySet), [["Archive", "n-4"]]);
});

test("a list that returns no value of the member a record was named by says so, does not call the name wrong, and stops offering that member", async () => {
  const bare = [{ id: "n-1", connectionDetails: { type: "MySql", path: "a" } }, { id: "n-2", connectionDetails: { type: "Web", path: "b" } }];
  const { start } = setup(listHandlers({ "fabric/70": () => completed({ value: bare }) }));
  const asked = await start(goal(["fabric/71"]), { [connectionRef]: { match: { displayName: "Archive" } } });
  assert.equal(asked.stop.reason, "no_match");
  assert.match(asked.questions[0].ask, /The list returns no displayName for any of its 2 records, so no record can be found by it there: this does not mean the name or value is wrong\./u);
  assert.deepEqual(asked.questions[0].facts.not_returned, ["displayName"]);
  assert.deepEqual(asked.questions[0].answer_forms.match, ["connectionDetails.path", "connectionDetails.type"]);
  assert.equal(asked.questions[0].facts.candidates.length, 2);
  const set = await start(goal(["fabric/71"]), { [connectionRef]: { set: { where: { displayName: "Archive" } } } });
  assert.equal(set.stop.reason, "member_not_returned");
  assert.match(set.stop.detail, /returns no displayName in any of the 2 records read, so the condition on it could not be checked\. This does not mean that no record meets it\./u);
  assert.doesNotMatch(set.stop.detail, /satisfy/u);
  assert.deepEqual(set.stop.facts.members_not_returned, ["displayName"]);
  const held = setup(namedHandlers());
  const wrong = await held.start(goal(["fabric/71"]), { [connectionRef]: { match: { displayName: "Nowhere" } } });
  assert.doesNotMatch(wrong.questions[0].ask, /The list returns no/u);
});

test("several fields in one answer must all match, a value that is only part of a field matches nothing, and a name still names a record", async () => {
  const narrowed = setup(namedHandlers());
  const both = await narrowed.start(goal(["fabric/71"]), { [connectionRef]: { match: { "connectionDetails.type": "AzureBlobs", displayName: "archive" } } });
  assert.equal(both.status, "needs_confirmation");
  assert.deepEqual(both.steps.find((step) => step.step === connectionRef).names, ["Archive"]);
  const partial = setup(namedHandlers());
  const none = await partial.start(goal(["fabric/71"]), byType("Azure"));
  assert.equal(none.status, "needs_answer");
  assert.match(none.questions[0].ask, /^No record of \/v1\/connections \(fabric\/70\) has /u);
  assert.equal(none.questions[0].facts.candidates_are, "all_records");
  assert.equal(writes(partial.invoker, "fabric/71").length, 0);
  const byPath = setup(namedHandlers());
  const unnamed = await byPath.start(goal(["fabric/71"]), { [connectionRef]: { match: { "connectionDetails.path": "https://one.example/b" } } });
  assert.equal(unnamed.status, "needs_confirmation");
  assert.deepEqual(unnamed.steps.find((step) => step.step === connectionRef).names, ["https://one.example/b"]);
  const byName = setup(namedHandlers());
  const named = await byName.start(goal(["fabric/71"]), { [connectionRef]: { match: { displayName: "Site" } } });
  assert.equal(named.status, "needs_confirmation");
  assert.deepEqual(named.steps.find((step) => step.step === connectionRef).names, ["Site"]);
});

test("a question previews matching connections and gives all their distinguishing fields in one read", async () => {
  const crowd = Array.from({ length: runLimits.candidate_preview_size + 3 }, (_, index) => ({ id: `b-${index}`, displayName: null, connectionDetails: { type: "AzureBlobs", path: `https://one.example/${index}` } }));
  const { invoker, start, call } = setup(namedHandlers([...crowd, namedConnections[0]]));
  const asked = await start(goal(["fabric/71"]), byType("AzureBlobs"));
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

test("a miss previews real choices and lets the person see all of them in one call", async () => {
  const many = Array.from({ length: 25 }, (_, index) => ({ id: `ws-${index}`, displayName: `Workspace ${index}` }));
  const { start, call } = setup(listHandlers({ "fabric/1": () => completed({ value: many }) }));
  const missing = await start(goal(["fabric/2"]), { "g1/path_parameters:workspaceId": { match: { displayName: "Nope" } } });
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

test("an identity condition given as an id is compared with each record without reading its resource list, and an id no record holds gives an empty set naming the ids seen", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/3": () => completed(null) }));
  const found = await start(goal(["fabric/3"]), { ...move, "g1/body:items": { set: { where: { folderId: "f-2" } } } });
  assert.deepEqual(found.confirmation.set.targets.map((target) => target.name), ["Costs"]);
  assert.equal(found.steps.some((step) => step.step === "g1/body:items/where:folderId"), false);
  const missing = await start(goal(["fabric/3"]), { ...move, "g1/body:items": { set: { where: { folderId: "f-9" } } } });
  assert.equal(missing.status, "stopped");
  assert.equal(missing.stop.reason, "empty_set");
  assert.match(missing.stop.detail, /f-1/u);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("candidates with the same name show their identity and the member that tells them apart", async () => {
  const twins = [{ id: "l-1", displayName: "Lake", type: "Lakehouse" }, { id: "l-2", displayName: "Lake", type: "SemanticModel" }, { id: "l-3", displayName: "Other", type: "Lakehouse" }];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: twins }) }));
  const asked = await start(goal(["fabric/24"]), { ...abc, "g1/path_parameters:itemId": { match: { displayName: "Lake" } } });
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked));
  assert.deepEqual(asked.questions[0].facts.candidates.map((candidate) => candidate.show), [{ type: "Lakehouse" }, { type: "SemanticModel" }]);
  assert.deepEqual(asked.questions[0].facts.candidates.map((candidate) => candidate.id), ["l-1", "l-2"]);
});

test("a record named with its type in the person's word is found through the name the corpus gives that type, and a word that is no type matches nothing", async () => {
  const twins = [{ id: "l-1", displayName: "Lake", type: "Lakehouse" }, { id: "l-2", displayName: "Lake", type: "SemanticModel" }, { id: "l-3", displayName: "Other", type: "Lakehouse" }];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: twins }) }));
  for (const word of ["dataset", "Power BI semantic model", "semantic model"]) {
    const found = await start(goal(["fabric/24"]), { ...abc, "g1/path_parameters:itemId": { match: { displayName: "Lake", type: word } } });
    assert.equal(found.status, "needs_confirmation", `${word}: ${JSON.stringify(found.stop ?? found.questions)}`);
    assert.deepEqual(found.confirmation.targets.filter((target) => target.for === "g1/path_parameters:itemId").map((target) => target.id), ["l-2"], word);
  }
  const none = await start(goal(["fabric/24"]), { ...abc, "g1/path_parameters:itemId": { match: { displayName: "Lake", type: "spreadsheet" } } });
  assert.equal(none.status, "needs_answer");
});

test("a name that stands for a numeric identity through meanings selects that record", async () => {
  const { invoker, start } = setup({ "fabric/46": () => completed({ value: [{ id: 0, displayName: "Dev stage" }, { id: 1, displayName: "QA stage" }, { id: 2, displayName: "Prod stage" }] }), "fabric/45": () => completed({ ok: true }, { result: { response: { ok: true } } }) });
  const result = await start(goal(["fabric/45"]), { "g1/path_parameters:stageId": { match: { displayName: "Test" } } });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(invoker.sent.find((entry) => entry.id === "fabric/45").values["path:stageId"], 1);
});

test("a per-record condition resolved on a list that was not read to its end stops rather than dropping the record", async () => {
  const { invoker, start } = setup({
    "fabric/47": () => completed({ value: [{ id: "a-1", displayName: "One", workspaceId: "ws-abc", folderId: "f-1" }] }),
    "fabric/48": () => completed({ value: [{ id: "f-2", displayName: "Archive" }], next: "more" }),
    "fabric/49": () => completed(null),
  });
  const result = await start(goal(["fabric/49"]), { "g1/body:items": { set: { where: { folderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(result.status, "stopped");
  assert.equal(result.stop.reason, "list_incomplete");
  assert.deepEqual(invoker.sent.find((entry) => entry.id === "fabric/48").values, { "path:workspaceId": "ws-abc" });
  assert.equal(writes(invoker, "fabric/49").length, 0);
});
