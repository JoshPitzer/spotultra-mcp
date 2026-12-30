import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { completed, groups, listHandlers, planningCorpus, refreshes, refreshHandlers, roleAssignments, roleHandlers, workspaces } from "./fixtures/chains.mjs";
import { setup, recordPages, goal, writes } from "./support/run-scenarios.mjs";
import { itemRows, readAs, writeRows } from "./support/runs.mjs";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";

const largeSet = 256;

const runTexts = JSON.parse(await readFile(new URL("../config/runs/texts.json", import.meta.url), "utf8"));

const abc = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

const failedRefresh = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } },
  "g1/path_parameters:datasetId": { set: { where: { "power-bi/183": { where: { status: "Failed" } } } } },
};

const refreshGoal = goal(["power-bi/184"]);

const names = (view) => view.confirmation.set.targets.map((target) => target.name);

const historyReads = (invoker) => writes(invoker, "power-bi/183").map((call) => call.values["path:datasetId"]);

const removeGoal = () => goal(["fabric/77"]);

const everyWorkspace = { "g1/path_parameters:workspaceId": { set: "all" } };

const assignments = (where) => ({ "g1/path_parameters:workspaceRoleAssignmentId": { set: { where } } });

const kelly = assignments({ "principal.userDetails.userPrincipalName": "kelly@example.com" });

const deleted = (invoker) => writes(invoker, "fabric/77").map((entry) => [entry.values["path:workspaceId"], entry.values["path:workspaceRoleAssignmentId"]]);

const assignmentReads = (invoker) => writes(invoker, "fabric/75").map((entry) => entry.values["path:workspaceId"]);

const answered = (status, code) => ({ status: "failed", sent: true, http_status: status, error: { code: "api_error_response", http_status: status, error_code: code, error_message: `${code}.` } });

const everyAssignment = () => ({ ...everyWorkspace, ...assignments({ "principal.userDetails.userPrincipalName": "kelly@example.com" }) });

const idless = [{ id: "d-sales", objectId: "o-sales", name: "Sales" }, { id: "d-costs", name: "Costs" }, { id: "d-new", name: "New" }, { id: "d-margins", objectId: "o-margins", name: "Margins" }];

test("a child-list condition reads the parent list once and each parent's child list once, and selects only parents with a matching child record", async () => {
  const { invoker, start, call } = setup(refreshHandlers());
  const pending = await start(refreshGoal, failedRefresh);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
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
  const answers = { ...failedRefresh, "g1/path_parameters:datasetId": { set: { where: { "power-bi/183": { where: { status: "Completed" } } } } } };
  const pending = await some.start(refreshGoal, answers);
  assert.deepEqual(names(pending), ["Sales", "Costs"]);
  const none = setup(refreshHandlers({ "power-bi/183": () => completed({ value: [] }) }));
  const empty = await none.start(refreshGoal, failedRefresh);
  assert.equal(empty.status, "stopped");
  assert.equal(empty.error.code, "empty_set");
  assert.equal(writes(none.invoker, "power-bi/184").length, 0);
});

test("a child-list condition stated with none selects the parents with no record in that list, or with no record that meets the conditions, and says in words which was read", async () => {
  const withNone = (none) => ({ ...failedRefresh, "g1/path_parameters:datasetId": { set: { where: { "power-bi/183": { none } } } } });
  const never = setup(refreshHandlers());
  const empty = await never.start(refreshGoal, withNone(true));
  assert.equal(empty.status, "needs_confirmation", JSON.stringify(empty.error));
  assert.deepEqual(names(empty), ["New"]);
  assert.match(readAs(empty.confirmation.set)[0], /read for the record holds no record at all\. Only records with none are selected\./u);
  assert.deepEqual(historyReads(never.invoker), ["d-sales", "d-costs", "d-new", "d-margins"]);
  const unfailed = setup(refreshHandlers());
  const clean = await unfailed.start(refreshGoal, withNone({ status: "Failed" }));
  assert.deepEqual(names(clean), ["Costs", "New"]);
  assert.match(readAs(clean.confirmation.set)[0], /^no record of .* read for the record meets all of this: status equals "Failed".* A record with no record in that list is selected as well\.$/u);
  const partial = setup(refreshHandlers({ "power-bi/183": (values) => completed({ value: refreshes[values["path:datasetId"]] }, { complete: values["path:datasetId"] !== "d-new" }) }));
  const stopped = await partial.start(refreshGoal, withNone(true));
  assert.equal(stopped.error.code, "list_incomplete");
  assert.equal(writes(partial.invoker, "power-bi/184").length, 0);
  const gone = setup(refreshHandlers({ "power-bi/183": (values) => values["path:datasetId"] === "d-new" ? { status: "failed", sent: true, http_status: 404, error: { code: "api_error_response", http_status: 404, error_code: "ItemNotFound" } } : completed({ value: refreshes[values["path:datasetId"]] }) }));
  const vanished = await gone.start(refreshGoal, withNone({ status: "Failed" }));
  assert.deepEqual(names(vanished), ["Costs"]);
  assert.deepEqual(vanished.confirmation.set.gone.records.map((entry) => entry.name), ["New"]);
});

test("a set selected by a field that has no value takes the records without it, with null or with an empty text, and says so", async () => {
  const datasets = [{ id: "d-1", name: "Owned" }, { id: "d-2" }, { id: "d-3", name: null }, { id: "d-4", name: "" }];
  const { start } = setup(refreshHandlers({ "power-bi/160": () => completed({ value: datasets }) }));
  const pending = await start(refreshGoal, { ...failedRefresh, "g1/path_parameters:datasetId": { set: { where: { name: { absent: true } } } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["d-2", "d-3", "d-4"]);
  assert.match(readAs(pending.confirmation.set)[0], /^name has no value \(it is missing, null or empty\)\. Only records without it are selected\./u);
});

test("a child-list condition is applied with the record's own conditions and reads child lists only for the records those leave", async () => {
  const { invoker, start } = setup(refreshHandlers());
  const answers = { ...failedRefresh, "g1/path_parameters:datasetId": { set: { where: { name: "margins", "power-bi/183": { where: { status: "Failed", refreshType: "ViaApi", startTime: { after: "2026-11-02" } } } } } } };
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
  assert.equal(stopped.error.code, "list_incomplete");
  assert.match(stopped.error.message, /datasets\/\{datasetId\}\/refreshes/u);
  assert.equal(writes(undecided.invoker, "power-bi/184").length, 0);
});

const userName = "principal.userDetails.userPrincipalName";

test("a condition on a member three levels deep selects by whole value in one named workspace, and never a record that lacks the member", async () => {
  const { invoker, start, call } = setup(roleHandlers());
  const pending = await start(removeGoal(), { ...abc, ...kelly });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets, [{ name: "kelly@example.com", id: "ra-1", show: { "principal.type": "User", role: "Owner" }, named_by: userName }]);
  assert.equal(pending.confirmation.set.scope, "Only the records of /v1/workspaces/{workspaceId}/roleAssignments that the signed-in account can access were read.");
  assert.deepEqual(deleted(invoker), []);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(invoker), [["ws-abc", "ra-1"]]);
});

test("deeper members and an external identity stated as its value select the same way, and the fields of the earlier cases still select", async () => {
  const targets = async (where) => {
    const { start } = setup(roleHandlers());
    const pending = await start(removeGoal(), { ...abc, ...assignments(where) });
    return pending.status === "needs_confirmation" ? pending.confirmation.set.targets.map((target) => target.id) : pending.error.code;
  };
  assert.deepEqual(await targets({ "grant.origin.channel.review.state": "inherited" }), ["ra-4"]);
  assert.deepEqual(await targets({ "principal.servicePrincipalDetails.aadAppId": "00000000-0000-0000-0000-00000000AAAA" }), ["ra-4"]);
  assert.deepEqual(await targets({ "principal.groupDetails.groupType": "securitygroup" }), ["ra-3"]);
  assert.deepEqual(await targets({ role: "viewer", "principal.type": "user" }), ["ra-2", "ra-7"]);
  assert.deepEqual(await targets({ role: "owner", "principal.userDetails.userPrincipalName": "kelly@example.com" }), ["ra-1"]);
  assert.equal(await targets({ "principal.userDetails.userPrincipalName": "kelly@example" }), "empty_set");
});

test("a set inside a set reads the outer list once and the inner list once per outer record, and confirms the targets grouped by outer record", async () => {
  const { invoker, start, call } = setup(roleHandlers());
  const pending = await start(removeGoal(), { ...everyWorkspace, ...assignments({ "principal.userDetails.userPrincipalName": "kelly@example.com" }) });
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
    { name: "ABC", id: "ws-abc", count: 1, targets: [{ name: "kelly@example.com", id: "ra-1", show: { "principal.type": "User", role: "Owner", "grant.origin.channel.review.state": "Direct" }, named_by: userName }] },
    { name: "Dup", id: "ws-dup-1", count: 1, targets: [{ name: " Kelly@Example.com", id: "ra-6", show: { "principal.type": "User", role: "Viewer" }, named_by: userName }] },
  ]);
  assert.equal(pending.items, undefined);
  assert.equal(pending.item_count, 2);
  assert.equal(writeRows(pending).length, 2);
  assert.equal(pending.confirmation.requests, undefined);
  const inner = "g1/path_parameters:workspaceRoleAssignmentId";
  assert.equal((await call({ run_id: pending.run_id, read: { step: inner } })).total, 2);
  assert.equal((await call({ run_id: pending.run_id, read: { step: inner, records_read: true } })).total, Object.values(roleAssignments).flat().length);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(invoker), [["ws-abc", "ra-1"], ["ws-dup-1", "ra-6"]]);
  assert.equal(assignmentReads(invoker).length, workspaces.length);
});

test("a set inside a set writes one record at a time and stops at the first write that does not complete", async () => {
  const { invoker, start, call } = setup(roleHandlers({ "fabric/77": (values) => values["path:workspaceRoleAssignmentId"] === "ra-3" ? { status: "failed", sent: true, http_status: 409, error: { code: "api_error_response" } } : completed(null) }));
  const pending = await start(removeGoal(), { ...everyWorkspace, ...assignments({ role: "viewer" }) });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.groups.map((group) => [group.name, group.count]), [["ABC", 3], ["XYZ", 1], ["Dup", 1]]);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "failed");
  assert.deepEqual(deleted(invoker), [["ws-abc", "ra-2"], ["ws-abc", "ra-3"]]);
  assert.deepEqual(itemRows(done).map((item) => item.outcome), ["completed", "failed", "not_sent", "not_sent", "not_sent"]);
});

test("an outer record with no inner match contributes nothing, and no match under any outer record is an empty set that sends nothing", async () => {
  const { invoker, start } = setup(roleHandlers());
  const stopped = await start(removeGoal(), { ...everyWorkspace, ...assignments({ "principal.userDetails.userPrincipalName": "nobody@example.com" }) });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.error.code, "empty_set");
  assert.match(stopped.error.message, /Only the records the signed-in account can access were read\..* Values of principal\.userDetails\.userPrincipalName in the list: kelly@example\.com, sam@example\.com/u);
  assert.equal(assignmentReads(invoker).length, workspaces.length);
  assert.deepEqual(deleted(invoker), []);
  const none = setup(roleHandlers({ "fabric/1": () => completed({ value: [] }) }));
  const empty = await none.start(removeGoal(), { ...everyWorkspace, ...assignments({ "principal.userDetails.userPrincipalName": "nobody@example.com" }) });
  assert.equal(empty.error.code, "empty_set");
  assert.deepEqual(assignmentReads(none.invoker), []);
});

test("nested selection and writes resume across many parents in one run, and a failed inner read names its parent", async () => {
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
  const pending = await large.start(removeGoal(), { ...everyWorkspace, ...assignments({ role: "viewer" }) });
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
  const refused = await denied.start(removeGoal(), { ...everyWorkspace, ...assignments({ role: "viewer" }) });
  assert.equal(refused.status, "stopped");
  assert.equal(refused.confirmation, undefined);
  assert.equal(refused.error.code, "failed");
  assert.match(refused.error.message, /^While reading \/v1\/workspaces\/\{workspaceId\}\/roleAssignments for the record of \/v1\/workspaces named XYZ: Reading fabric\/75 failed: HTTP 403, code InsufficientPrivileges\./u);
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
  const request = goal(["power-bi/184"]);
  const pending = await start(request, { ...failedRefresh, "g1/path_parameters:groupId": { set: "all" } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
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
    const archive = { match: { displayName: "Archive" } };
    const lookup = operator === "single" ? archive : { [operator]: [archive, { match: { displayName: "Old" } }] };
    const { invoker, start, call } = setup(roleHandlers({
      "fabric/1": () => completed({ value: workspaces.slice(0, 2) }),
      "fabric/4": (values) => completed({ value: [{ id: values["path:workspaceId"], displayName: "Archive" }] }),
      "fabric/75": () => completed({ value: workspaces.slice(0, 2).map(({ id }) => ({ id, grant: { origin: { folderId: id } } })) }),
    }));
    const pending = await start(removeGoal(), { ...everyWorkspace, ...assignments({ "grant.origin.folderId": lookup }) });
    assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions));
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
  const stopped = await start(goal(["power-bi/184"]), {
    "g1/path_parameters:groupId": { set: "all" },
    "g1/path_parameters:datasetId": { set: { where: { "power-bi/183": { none: { status: "Failed" } } } } },
  });
  assert.equal(stopped.status, "stopped");
  assert.match(stopped.error.message, /verified/u);
  assert.equal(stopped.confirmation, undefined);
  assert.equal(writes(invoker, "power-bi/184").length, 0);
});

test("a nested identity condition can bind a lookup from the inner record itself", async () => {
  const corpus = planningCorpus();
  const entry = structuredClone(corpus.valueSource("fabric/75"));
  const condition = entry.document.lists[0].conditions.find((c) => c.member.endsWith("grant.origin.folderId"));
  condition.resource.context = [{ input: "path_parameters:workspaceId", from_member: "response:value[].sourceWorkspace" }];
  const fixture = { ...corpus, valueSource: (id) => id === "fabric/75" ? entry : corpus.valueSource(id) };
  const { invoker, start, call } = setup(roleHandlers({
    "fabric/1": () => completed({ value: workspaces.slice(0, 2) }),
    "fabric/75": (values) => completed({ value: [
      { id: "included", sourceWorkspace: "other", grant: { origin: { folderId: "f-other" } } },
      { id: "excluded", sourceWorkspace: values["path:workspaceId"], grant: { origin: { folderId: "f-other" } } },
    ] }),
    "fabric/4": (values) => completed({ value: [{ id: "f-" + values["path:workspaceId"], displayName: "Archive" }] }),
  }), undefined, fixture);
  const pending = await start(removeGoal(), { ...everyWorkspace, ...assignments({ "grant.origin.folderId": { match: { displayName: "Archive" } } }) });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions));
  assert.deepEqual(writes(invoker, "fabric/4").map(({ values }) => values["path:workspaceId"]), ["other", "ws-abc", "ws-xyz"]);
  assert.deepEqual(deleted(invoker), []);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(invoker), [["ws-abc", "included"], ["ws-xyz", "included"]]);
});

test("ambiguous names within a nested parent stop before any write", async () => {
  const { invoker, start } = setup(roleHandlers({
    "fabric/4": () => completed({ value: [{ id: "one", displayName: "Archive" }, { id: "two", displayName: "Archive" }] }),
  }));
  const stopped = await start(removeGoal(), { ...everyWorkspace, ...assignments({ "grant.origin.folderId": { match: { displayName: "Archive" } } }) });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.error.code, "record_condition_ambiguous");
  assert.match(stopped.error.message, /ABC/u);
  assert.deepEqual(deleted(invoker), []);
});

test("a value of the outer record fills an input of each inner record's request", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/10": () => completed({ id: "copy" }) }));
  const pending = await start(goal(["power-bi/10"]), {
    "g1/path_parameters:groupId": { set: "all" },
    "g1/path_parameters:reportId": { set: "all" },
    "g1/body:name": { from_record: { set: "g1/path_parameters:groupId", member: "name" } },
  });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, groups.length * 3);
  assert.deepEqual(pending.confirmation.set.groups.map((group) => [group.name, group.count]), groups.map((group) => [group.name, 3]));
  assert.equal(pending.confirmation.set.scope, "Only the records of /v1.0/myorg/groups, /v1.0/myorg/groups/{groupId}/reports that the signed-in account can access were read.");
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "power-bi/10").slice(0, 4).map((entry) => [entry.values["path:groupId"], entry.values["path:reportId"], entry.values["body:name"]]), [["g-abc", "r-1", "ABC"], ["g-abc", "r-2", "ABC"], ["g-abc", "r-3", "ABC"], ["g-xyz", "r-1", "XYZ"]]);
});

async function childStep() {
  const plan = await buildPlan(planningCorpus(), parsePlanRequest({ goal: refreshGoal, answers: failedRefresh }));
  return plan.steps.find((step) => step.role === "child_list");
}

test("the reads a child-list condition makes are made once per parent and the records it read can be paged", async () => {
  const { invoker, start, call } = setup(refreshHandlers());
  const pending = await start(refreshGoal, failedRefresh);
  const child = await childStep();
  assert.equal(child.operation, "power-bi/183");
  assert.equal(historyReads(invoker).length, 4);
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.name), ["Sales", "Margins"]);
  const read = await call({ run_id: pending.run_id, read: { step: child.key, records_read: true, limit: 2 } });
  assert.deepEqual([read.total, read.records.length, read.records_read], [Object.values(refreshes).flat().length, 2, true]);
  const selected = await call({ run_id: pending.run_id, read: { step: "g1/path_parameters:datasetId" } });
  assert.deepEqual(selected.records.map((record) => record.id), ["d-sales", "d-margins"]);
  const all = await call({ run_id: pending.run_id, read: { step: "g1/path_parameters:datasetId", records_read: true } });
  assert.deepEqual(all.records.map((record) => record.id), ["d-sales", "d-costs", "d-new", "d-margins"]);
  await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(historyReads(invoker).length, 4);
});

test("the records a child list read are paged with the parent each was read under", async () => {
  const { start, call } = setup(refreshHandlers());
  const pending = await start(refreshGoal, failedRefresh);
  const child = await childStep();
  const read = await call({ run_id: pending.run_id, read: { step: child.key, records_read: true } });
  assert.equal(read.parents, undefined);
  assert.deepEqual(read.records.slice(0, 3).map((entry) => entry.parent), [{ name: "Sales", id: "d-sales" }, { name: "Sales", id: "d-sales" }, { name: "Costs", id: "d-costs" }]);
  assert.ok(read.records.every((entry) => typeof entry.record.status === "string"));
  const second = await call({ run_id: pending.run_id, read: { step: child.key, records_read: true, offset: 2, limit: 1 } });
  assert.deepEqual(second.records.map((entry) => entry.parent), [{ name: "Costs", id: "d-costs" }]);
  assert.match(read.records_say, /Each entry holds record, as the list returned it, and parent/u);
  assert.deepEqual(pending.confirmation.set.targets.map((target) => [target.name, target.matched_in[0].count, target.matched_in[0].records[0].status.toLowerCase()]), [["Sales", 1, "failed"], ["Margins", 1, "failed"]]);
});

test("an outer record that no longer exists when its inner list is read contributes nothing and is named as gone; any other answer still stops the run", async () => {
  const gone = setup(roleHandlers({ "fabric/75": (values) => values["path:workspaceId"] === "ws-xyz" ? answered(404, "WorkspaceNotFound") : completed({ value: roleAssignments[values["path:workspaceId"]] ?? [] }) }));
  const pending = await gone.start(removeGoal(), everyAssignment());
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.deepEqual(pending.confirmation.set.groups.map((group) => group.name), ["ABC", "Dup"]);
  assert.deepEqual(pending.confirmation.set.gone, { says: "1 records of the outer list no longer existed when their own list was read, so they contribute nothing: XYZ.", count: 1, records: [{ name: "XYZ", id: "ws-xyz", list: "/v1/workspaces/{workspaceId}/roleAssignments", http_status: 404, error_code: "WorkspaceNotFound" }] });
  assert.equal(assignmentReads(gone.invoker).length, workspaces.length);
  const done = await gone.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(gone.invoker), [["ws-abc", "ra-1"], ["ws-dup-1", "ra-6"]]);
  const refused = setup(roleHandlers({ "fabric/75": (values) => values["path:workspaceId"] === "ws-xyz" ? answered(403, "InsufficientPrivileges") : completed({ value: roleAssignments[values["path:workspaceId"]] ?? [] }) }));
  const stopped = await refused.start(removeGoal(), everyAssignment());
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.error.code, "failed");
  assert.match(stopped.error.message, /named XYZ/u);
  assert.equal(deleted(refused.invoker).length, 0);
  const all = setup(roleHandlers({ "fabric/75": () => answered(404, "WorkspaceNotFound") }));
  const empty = await all.start(removeGoal(), everyAssignment());
  assert.equal(empty.error.code, "empty_set");
  assert.match(empty.error.message, /4 records of the outer list no longer existed/u);
});

test("a parent whose child list answers that it no longer exists is not selected and is named as gone, and another failure of that read stops the run", async () => {
  const gone = setup(refreshHandlers({ "power-bi/183": (values) => values["path:datasetId"] === "d-costs" ? answered(404, "ItemNotFound") : completed({ value: refreshes[values["path:datasetId"]] ?? [] }) }));
  const pending = await gone.start(refreshGoal, failedRefresh);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.deepEqual(names(pending), ["Sales", "Margins"]);
  assert.deepEqual(pending.confirmation.set.gone.records.map((entry) => [entry.name, entry.http_status]), [["Costs", 404]]);
  const failing = setup(refreshHandlers({ "power-bi/183": (values) => values["path:datasetId"] === "d-costs" ? answered(500, "InternalError") : completed({ value: refreshes[values["path:datasetId"]] ?? [] }) }));
  const stopped = await failing.start(refreshGoal, failedRefresh);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.error.code, "failed");
});

test("every parent of a list without a key that no longer exists is named as gone, not only the first", async () => {
  const corpus = planningCorpus();
  const datasets = corpus.valueSource("power-bi/160");
  datasets.document = structuredClone(datasets.document);
  datasets.document.lists[0].key = null;
  const { start } = setup(refreshHandlers({ "power-bi/183": (values) => ["d-costs", "d-new"].includes(values["path:datasetId"]) ? answered(404, "ItemNotFound") : completed({ value: refreshes[values["path:datasetId"]] ?? [] }) }), undefined, corpus);
  const view = await start(goal(["power-bi/160"]), { "g1/path_parameters:groupId": { match: { name: "ABC" } }, "g1/list": { set: { where: { "power-bi/183": { where: { status: "Failed" } } } } } });
  assert.equal(view.status, "completed", JSON.stringify(view.error));
  const marker = runTexts.parent_gone_note[1];
  const gone = (view.notes ?? []).filter((note) => note.includes(marker));
  assert.deepEqual(gone.map((note) => note.slice(0, note.indexOf(marker))).sort(), ["Costs", "New"], JSON.stringify(view.notes));
});

test("a parent read twice under the same child list is named as gone once, by its ID or, without one, as its own record", async () => {
  const corpus = planningCorpus();
  const refresh = corpus.valueSource("power-bi/184");
  refresh.document = structuredClone(refresh.document);
  refresh.document.members[1].source.identity = "response:value[].objectId";
  const { start } = setup(refreshHandlers({
    "power-bi/160": () => completed({ value: idless }),
    "power-bi/183": (values) => values["path:datasetId"] === "d-sales" ? completed({ value: refreshes["d-sales"] }) : answered(404, "ItemNotFound"),
  }), undefined, corpus);
  const pending = await start(refreshGoal, {
    "g1/path_parameters:groupId": { match: { name: "ABC" } },
    "g1/path_parameters:datasetId": { set: { where: { $or: [{ "power-bi/183": { where: { status: "Failed" } } }, { "power-bi/183": { where: { refreshType: "OnDemand" } } }] } } },
  });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.deepEqual(names(pending), ["Sales"]);
  assert.equal(pending.confirmation.set.gone.count, 3);
  assert.deepEqual(pending.confirmation.set.gone.records.map((entry) => [entry.name, entry.id]), [["Costs", null], ["New", null], ["Margins", "o-margins"]]);
});
