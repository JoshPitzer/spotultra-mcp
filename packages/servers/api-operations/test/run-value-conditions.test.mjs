import assert from "node:assert/strict";
import test from "node:test";
import { items, planningCorpus, refreshHandlers, roleHandlers } from "./fixtures/chains.mjs";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { candidateRows, readAs, runQuestions } from "./support/runs.mjs";
import { setup, goal, writes } from "./support/run-scenarios.mjs";
import { connectionsBy, itemsBy, workspacesBy } from "./support/run-scenario-builders.mjs";
import { typedConnections, namedWorkspaces, taggedItems, failedRefreshAnswers, buildRefreshGoal } from "./fixtures/run-scenarios.mjs";


const tagged = taggedItems();

const failedRefresh = failedRefreshAnswers();

const refreshGoal = buildRefreshGoal();

const names = (view) => view.confirmation.set.targets.map((target) => target.name);

const typed = typedConnections();

const named = namedWorkspaces();

async function boundWhere(operation, ref, where) {
  const plan = await buildPlan(planningCorpus(), parsePlanRequest({ goal: goal([operation]), answers: { [ref]: { set: { where } } } }));
  return plan.inputs.find((input) => input.ref === ref).binding.where;
}

test("any_of reads the list once, confirms every record with one of the values by name in one confirmation and deletes them in one run", async () => {
  const { view, invoker, call, names } = await connectionsBy({ "connectionDetails.type": { any_of: ["File", "Folder"] } }, typed);
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.error));
  assert.deepEqual(names, ["Reports share", "Landing"]);
  assert.deepEqual([view.confirmation.set.count, view.confirmation.set.records_read], [2, typed.length]);
  assert.deepEqual(view.confirmation.set.conditions_read_as, { "g1/path_parameters:connectionId": ["connectionDetails.type is one of: \"File\", \"Folder\". A record without it is not selected."] });
  assert.equal((await boundWhere("fabric/71", "g1/path_parameters:connectionId", { "connectionDetails.type": { any_of: ["File", "Folder"] } }))[0].alternatives.operator, "any_of");
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/70"]);
  const done = await call({ run_id: view.run_id, confirm: view.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/71").map((write) => write.values["path:connectionId"]), ["y-1", "y-2"]);
  assert.equal(writes(invoker, "fabric/70").length, 1);
});

test("none_of selects every record with another value and every record without the field, and the confirmation says so", async () => {
  const { view, invoker, call, names } = await connectionsBy({ "connectionDetails.type": { none_of: ["AzureDataLakeStorage"] } }, typed);
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.error));
  assert.deepEqual(names, ["Reports share", "Landing", "Warehouse", "Untyped", "Null type"]);
  assert.deepEqual([view.confirmation.set.count, view.confirmation.set.records_read], [5, typed.length]);
  assert.deepEqual(readAs(view.confirmation.set), ["connectionDetails.type is none of: \"AzureDataLakeStorage\". A record without it is selected. 2 of the 5 selected records have no value for it."]);
  assert.equal(writes(invoker, "fabric/71").length, 0);
  const done = await call({ run_id: view.run_id, confirm: view.confirmation.digest });
  assert.deepEqual(writes(invoker, "fabric/71").map((write) => write.values["path:connectionId"]), ["y-1", "y-2", "y-4", "y-5", "y-6"]);
  assert.equal(done.status, "completed");
});

test("several excluded values and a condition beside them must all hold", async () => {
  assert.deepEqual((await connectionsBy({ "connectionDetails.type": { none_of: ["file", "sql"] } }, typed)).names, ["Landing", "Lake", "Untyped", "Null type"]);
  assert.deepEqual((await connectionsBy({ "connectionDetails.type": { none_of: ["file", "sql"] }, displayName: { any_of: ["Lake", "Untyped"] } }, typed)).names, ["Lake", "Untyped"]);
});

test("an excluded text value that no record read has stops the run instead of selecting every record", async () => {
  const { view, invoker } = await connectionsBy({ "connectionDetails.type": { none_of: ["Azure Data Lake Storage"] } }, typed);
  assert.equal(view.status, "stopped");
  assert.equal(view.error.code, "exclusion_unmatched");
  assert.match(view.error.message, /No record of \/v1\/connections has connectionDetails\.type equal to "Azure Data Lake Storage"/u);
  assert.match(view.error.message, /AzureDataLakeStorage/u);
  assert.equal(view.confirmation, undefined);
  assert.equal(writes(invoker, "fabric/71").length, 0);
  const partly = await connectionsBy({ "connectionDetails.type": { none_of: ["File", "Oracle"] } }, typed);
  assert.equal(partly.view.error.code, "exclusion_unmatched");
  assert.match(partly.view.error.message, /"Oracle"/u);
});

test("an included value among several that no record has is reported with the set, and none matching is an empty set", async () => {
  const { view, names } = await connectionsBy({ "connectionDetails.type": { any_of: ["File", "Oracle"] } }, typed);
  assert.equal(view.status, "needs_confirmation");
  assert.deepEqual(names, ["Reports share"]);
  assert.ok(view.notes.some((note) => /No record of \/v1\/connections has connectionDetails\.type equal to "Oracle"/u.test(note)));
  const none = await connectionsBy({ "connectionDetails.type": { any_of: ["Oracle", "Db2"] } }, typed);
  assert.equal(none.view.error.code, "empty_set");
  assert.equal(writes(none.invoker, "fabric/71").length, 0);
});

test("allowed values stated with any_of or none_of are read without the list's filter, and an excluded allowed value no record has excludes nothing", async () => {
  const either = await itemsBy({ type: { any_of: ["report", "semantic model"] } });
  assert.deepEqual(either.names, ["Sales", "Costs", "Model", "Margins"]);
  const except = await itemsBy({ type: { none_of: ["report"] } });
  assert.deepEqual(except.names, ["Model"]);
  assert.equal(writes(except.invoker, "fabric/2")[0].values["query:type"], undefined);
  const unused = await itemsBy({ type: { none_of: ["lakehouse"] } });
  assert.equal(unused.view.status, "needs_confirmation");
  assert.deepEqual(unused.names, ["Sales", "Costs", "Model", "Margins"]);
});

test("each value of an identity condition is resolved through its list: any_of selects the union and none_of the rest", async () => {
  const either = await itemsBy({ folderId: { any_of: [{ match: { displayName: "Q1" } }, { match: { displayName: "Archive" } }] } }, [...items, { id: "it-5", displayName: "Loose", type: "Report" }]);
  assert.equal(either.view.status, "needs_confirmation", JSON.stringify(either.view.error ?? either.view.questions));
  assert.deepEqual(either.names, ["Sales", "Costs", "Model", "Margins"]);
  assert.equal(writes(either.invoker, "fabric/4").length, 1);
  assert.deepEqual(readAs(either.view.confirmation.set), ["folderId is one of: Q1 (ID f-1), Archive (ID f-2). A record without it is not selected."]);
  const except = await itemsBy({ folderId: { none_of: [{ match: { displayName: "Archive" } }] } }, [...items, { id: "it-5", displayName: "Loose", type: "Report" }]);
  assert.deepEqual(except.names, ["Sales", "Model", "Margins", "Loose"]);
  assert.deepEqual(readAs(except.view.confirmation.set), ["folderId is none of: Archive (ID f-2). A record without it is selected. 1 of the 4 selected records have no value for it."]);
  const byId = await itemsBy({ folderId: { none_of: ["f-9"] } });
  assert.equal(byId.view.error.code, "exclusion_unmatched");
});

test("a misspelt name in none_of asks at that value's own ref before anything is selected, and the chosen record continues the run", async () => {
  const { view, invoker, call } = await itemsBy({ folderId: { none_of: [{ match: { displayName: "Archiv" } }] } });
  assert.equal(view.status, "needs_answer");
  assert.equal(view.error?.code ?? "no_match", "no_match");
  assert.equal(runQuestions(view)[0].ref, "g1/body:items/where:folderId/each:0");
  assert.equal(writes(invoker, "fabric/2").length, 0);
  const archive = candidateRows(view, "g1/body:items/where:folderId/each:0").find((candidate) => candidate.name === "Archive");
  const picked = await call({ run_id: view.run_id, answers: { "g1/body:items/where:folderId/each:0": { token: archive.token } } });
  assert.equal(picked.status, "needs_confirmation", JSON.stringify(picked.error ?? picked.questions));
  assert.deepEqual(picked.confirmation.set.targets.map((target) => target.name), ["Sales", "Model", "Margins"]);
  assert.equal(writes(invoker, "fabric/3").length, 0);
  assert.match(readAs(picked.confirmation.set)[0], /^folderId is none of: Archive \(ID f-2\)\./u);
});

test("a condition answered by choosing a candidate is read back with that record's name and ID, never as null", async () => {
  const { view, call } = await itemsBy({ folderId: { match: { displayName: "Archiv" } } });
  assert.equal(view.status, "needs_answer");
  const [question] = runQuestions(view);
  const archive = candidateRows(view, question.ref).find((candidate) => candidate.name === "Archive");
  const picked = await call({ run_id: view.run_id, answers: { [question.ref]: { token: archive.token } } });
  assert.equal(picked.status, "needs_confirmation", JSON.stringify(picked.error ?? picked.questions));
  assert.deepEqual(readAs(picked.confirmation.set), ["folderId is Archive (ID f-2). A record without it is not selected."]);
  assert.doesNotMatch(JSON.stringify(readAs(picked.confirmation.set)), /null/u);
});

test("inside a list of the record, any_of means some element has one of the values and none_of means no element has any of them", async () => {
  const either = await itemsBy({ "tags[].displayName": { any_of: ["finance", "other"] } }, tagged);
  assert.deepEqual(either.names, ["Budget", "Roster", "Upper"]);
  const except = await itemsBy({ "tags[].displayName": { none_of: ["finance"] } }, tagged);
  assert.deepEqual(except.names, ["Roster", "Empty", "Absent", "Partial", "Nulls", "NotArray"]);
  assert.deepEqual(readAs(except.view.confirmation.set), ["no element of tags[].displayName is any of: \"finance\". A record with no element is selected. 4 of the 6 selected records have no value for it."]);
  const beside = await itemsBy({ "tags[].displayName": { none_of: ["finance"] }, "users[].identifier": "ann@example.com", "users[].accessRight": "owner" }, tagged);
  assert.deepEqual(beside.names, ["Roster"]);
  const sameElement = await itemsBy({ "users[].identifier": { any_of: ["ann@example.com", "bob@example.com"] }, "users[].accessRight": "owner" }, tagged);
  assert.deepEqual(sameElement.names, ["Budget", "Roster"]);
  const byTag = await itemsBy({ "tags[].id": { none_of: [{ match: { displayName: "Finance" } }] } }, tagged);
  assert.deepEqual(byTag.names, ["Roster", "Empty", "Absent", "Upper", "Partial", "Nulls", "NotArray"]);
});

test("any_of inside a child-list condition selects parents with a child record that has one of the values", async () => {
  const { invoker, start } = setup(refreshHandlers());
  const pending = await start(refreshGoal, { ...failedRefresh, "g1/path_parameters:datasetId": { set: { where: { "power-bi/183": { where: { status: { any_of: ["Failed", "Completed"] } } } } } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.deepEqual(names(pending), ["Sales", "Costs", "Margins"]);
  assert.equal(writes(invoker, "power-bi/184").length, 0);
});

test("none_of in the inner set of a set inside a set keeps records without the field and is checked over every outer record's read", async () => {
  const { invoker, start } = setup(roleHandlers());
  const answers = (value) => ({
    "g1/path_parameters:workspaceId": { set: "all" },
    "g1/path_parameters:workspaceRoleAssignmentId": { set: { where: { "principal.userDetails.userPrincipalName": { none_of: [value] } } } },
  });
  const pending = await start(goal(["fabric/77"]), answers("sam@example.com"));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.deepEqual(pending.confirmation.set.groups.map((group) => [group.name, group.targets.map((target) => target.id)]), [["ABC", ["ra-1", "ra-3", "ra-4", "ra-7"]], ["Dup", ["ra-6"]]]);
  assert.equal(pending.confirmation.set.records_read, 7);
  const typo = await start(goal(["fabric/77"]), {
    ...answers("sam@example.org"),
    "g1/path_parameters:workspaceRoleAssignmentId": { set: { where: { "principal.userDetails.userPrincipalName": { none_of: ["sam@example.org"] } } } },
  });
  assert.equal(typo.error.code, "exclusion_unmatched");
  assert.equal(writes(invoker, "fabric/77").length, 0);
});

test("contains reads the list once, confirms every matching workspace by name in one confirmation and deletes them in one run", async () => {
  const { view, invoker, call, ids } = await workspacesBy({ displayName: { contains: "Test" } }, named);
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.error));
  assert.deepEqual(ids, ["w-1", "w-2", "w-3", "w-7"]);
  assert.deepEqual(view.confirmation.set.targets.map((target) => target.name), ["Test alpha", "beta TEST", " Contest entries ", "Café test"]);
  assert.deepEqual([view.confirmation.set.count, view.confirmation.set.records_read], [4, named.length]);
  assert.deepEqual(readAs(view.confirmation.set), ["displayName contains \"Test\", ignoring case and outer spaces; longer texts that hold it are selected too. A record without it is not selected."]);
  assert.deepEqual((await boundWhere("fabric/22", "g1/path_parameters:workspaceId", { displayName: { contains: "Test" } }))[0].tests, [{ operator: "contains", operand: "Test" }]);
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/1"]);
  const done = await call({ run_id: view.run_id, confirm: view.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/22").map((write) => write.values["path:workspaceId"]), ["w-1", "w-2", "w-3", "w-7"]);
  assert.equal(writes(invoker, "fabric/1").length, 1);
});

test("starts_with and ends_with select the same way, ignoring case, outer spaces and the Unicode form, and never a record without text", async () => {
  assert.deepEqual((await workspacesBy({ displayName: { starts_with: "test" } }, named)).ids, ["w-1"]);
  assert.deepEqual((await workspacesBy({ displayName: { ends_with: "TEST" } }, named)).ids, ["w-2", "w-7"]);
  assert.deepEqual((await workspacesBy({ displayName: { ends_with: "entries" } }, named)).ids, ["w-3"]);
  assert.deepEqual((await workspacesBy({ displayName: { starts_with: "CONTEST" } }, named)).ids, ["w-3"]);
  assert.deepEqual((await workspacesBy({ displayName: { starts_with: "Café" } }, named)).ids, ["w-7"]);
  assert.deepEqual((await workspacesBy({ displayName: { contains: "5" } }, named)).view.error.code, "empty_set");
});

test("a fragment that matches nothing is an empty set that names the values the list holds, and nothing is sent", async () => {
  const { view, invoker } = await workspacesBy({ displayName: { contains: "Staging" } }, named);
  assert.equal(view.status, "stopped");
  assert.equal(view.error.code, "empty_set");
  assert.match(view.error.message, /Values of displayName in the list: Test alpha/u);
  assert.equal(view.confirmation, undefined);
  assert.equal(writes(invoker, "fabric/22").length, 0);
});

test("a plain value is still compared with the whole text: part of a name selects nothing", async () => {
  const part = await workspacesBy({ displayName: "Test" }, named);
  assert.equal(part.view.error.code, "empty_set");
  assert.equal(writes(part.invoker, "fabric/22").length, 0);
  assert.deepEqual((await workspacesBy({ displayName: "test alpha" }, named)).ids, ["w-1"]);
  assert.deepEqual((await workspacesBy({ displayName: "Contest entries" }, named)).ids, ["w-3"]);
});

test("a fragment among any_of or none_of values, and beside another condition, selects with them", async () => {
  const either = await connectionsBy({ displayName: { any_of: ["Lake", { starts_with: "Re" }] } }, typed);
  assert.deepEqual(either.names, ["Reports share", "Lake"]);
  assert.deepEqual(readAs(either.view.confirmation.set), ["displayName is one of: \"Lake\", starts with \"Re\". A record without it is not selected."]);
  const except = await connectionsBy({ displayName: { none_of: [{ ends_with: "share" }] } }, typed);
  assert.deepEqual(except.names, ["Landing", "Lake", "Warehouse", "Untyped", "Null type"]);
  const beside = await connectionsBy({ "connectionDetails.type": "file", displayName: { any_of: [{ contains: "type" }, { contains: "share" }] } }, typed);
  assert.deepEqual(beside.names, ["Reports share"]);
  const both = await connectionsBy({ displayName: { starts_with: "La" }, "connectionDetails.type": { contains: "lake" } }, typed);
  assert.deepEqual(both.names, ["Lake"]);
});

test("an excluded fragment that no record has stops the run, and an included one is reported with the set", async () => {
  const { view, invoker } = await connectionsBy({ displayName: { none_of: [{ starts_with: "Zz" }] } }, typed);
  assert.equal(view.error.code, "exclusion_unmatched");
  assert.match(view.error.message, /No record of \/v1\/connections has a displayName that starts with "Zz"/u);
  assert.match(view.error.message, /Reports share/u);
  assert.equal(writes(invoker, "fabric/71").length, 0);
  const included = await connectionsBy({ displayName: { any_of: ["Lake", { contains: "Zz" }] } }, typed);
  assert.deepEqual(included.names, ["Lake"]);
  assert.ok(included.view.notes.some((note) => /has a displayName that contains "Zz"/u.test(note)));
});

test("a fragment inside a list of the record is met by any element, and inside a child-list condition by any record of that list", async () => {
  const tags = await itemsBy({ "tags[].displayName": { starts_with: "fin" } }, tagged);
  assert.deepEqual(tags.names, ["Budget", "Upper", "Partial"]);
  assert.deepEqual(readAs(tags.view.confirmation.set), ["at least one element of tags[].displayName starts with \"fin\", ignoring case and outer spaces; longer texts that begin with it are selected too. A record with no element is not selected."]);
  const without = await itemsBy({ "tags[].displayName": { none_of: [{ ends_with: "team" }] } }, tagged);
  assert.deepEqual(without.names, ["Budget", "Roster", "Empty", "Absent", "Upper", "Nulls", "NotArray"]);
  const { start } = setup(refreshHandlers());
  const pending = await start(refreshGoal, { ...failedRefresh, "g1/path_parameters:datasetId": { set: { where: { "power-bi/183": { where: { status: { starts_with: "fail" } } } } } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.deepEqual(names(pending), ["Sales", "Margins"]);
});
