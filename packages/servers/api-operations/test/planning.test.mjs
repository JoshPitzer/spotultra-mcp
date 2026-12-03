import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, conditionForms, parsePlanRequest } from "../dist/src/planning/index.js";
import { planningCorpus } from "./fixtures/chains.mjs";

const corpus = planningCorpus();

function plan(goal, answers, view = {}) {
  return buildPlan(corpus, parsePlanRequest({ goal, ...(answers === undefined ? {} : { answers }), ...view }));
}

function setOf(result, ref) {
  const forms = (ref === undefined ? result.questions[0] : result.questions.find((question) => question.ref === ref)).answer_forms.set;
  const list = forms.conditions_in === undefined ? {} : result.lists[forms.conditions_in];
  const expanded = result.expanded?.[forms.conditions_in] ?? {};
  const conditions = list.conditions?.map((row) => expanded[row.member] ?? row);
  const says = conditionForms(result.lists).condition_forms?.texts ?? {};
  return { ...forms, ...list, ...(conditions === undefined ? {} : { conditions }), ...Object.fromEntries((list.forms ?? []).map((name) => [name, says[name]])) };
}

function goal(operations, need = "move every report in workspace ABC into the Archive folder") {
  return { operations, need: { said: need } };
}

function input(result, ref) {
  return result.inputs.find((entry) => entry.ref === ref);
}

const several = ["any_of", "none_of", "absent", "present"];
const fragments = ["starts_with", "ends_with", "contains"];
const text = ["any_of", "none_of", ...fragments, "absent", "present"];

const moveAnswers = {
  "g1/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } },
  "g1/body:items": { from: "person", said: "every report", set: { where: { type: "report" } } },
  "g1/body:targetFolderId": { from: "person", said: "into the Archive folder", match: { displayName: "Archive" } },
};

test("a goal with nothing stated asks for each required input and is not runnable", async () => {
  const result = await plan(goal(["fabric/3"]));
  assert.equal(result.runnable, false);
  assert.deepEqual(result.questions.map((question) => question.ref).sort(), ["g1/body:items", "g1/path_parameters:workspaceId"]);
  assert.equal(input(result, "g1/body:targetFolderId").state, "left_out");
  assert.deepEqual(result.optional, [{ ref: "g1/body:targetFolderId", kind: "identity", match: ["displayName"] }]);
  assert.deepEqual(result.proposed, []);
  const items = result.questions.find((question) => question.ref === "g1/body:items");
  assert.deepEqual(items.answer_forms.match, ["displayName"]);
  assert.equal(items.answer_forms.set.fills_list, true);
  assert.equal(items.answer_forms.set.max_items_per_request, 2);
  assert.match(items.why, /fabric\/3/u);
});

test("stated answers produce a backward chain whose lookups run before the write", async () => {
  const result = await plan(goal(["fabric/3"]), moveAnswers);
  assert.equal(result.runnable, true);
  assert.deepEqual(result.set, { ref: "g1/body:items", step: "g1", fills: true });
  const order = result.steps.map((step) => step.key);
  assert.equal(order.at(-1), "g1");
  assert.ok(order.indexOf("g1/path_parameters:workspaceId") < order.indexOf("g1/body:items"));
  assert.ok(order.indexOf("g1/path_parameters:workspaceId") < order.indexOf("g1/body:targetFolderId"));
  const where = input(result, "g1/body:items").binding.where;
  assert.deepEqual(where.map((condition) => [condition.member, condition.value, condition.applied]), [["response:value[].type", "Report", "filter"]]);
  assert.deepEqual(input(result, "g1/body:items/query_parameters:type").binding, { kind: "value", value: "Report" });
  assert.deepEqual(input(result, "g1/body:items/path_parameters:workspaceId").binding, { kind: "context", ref: "g1/path_parameters:workspaceId" });
  assert.deepEqual(input(result, "g1/path_parameters:workspaceId").binding.match, { "response:value[].displayName": "ABC" });
  assert.equal(input(result, "g1/path_parameters:workspaceId").said, "in workspace ABC");
});

test("the plan digest is deterministic and changes with the answers", async () => {
  const first = await plan(goal(["fabric/3"]), moveAnswers);
  const second = await plan(goal(["fabric/3"]), structuredClone(moveAnswers));
  assert.equal(first.plan_sha256, second.plan_sha256);
  const changed = await plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:targetFolderId": { from: "person", said: "into Q1", match: { displayName: "Q1" } } });
  assert.notEqual(changed.plan_sha256, first.plan_sha256);
});

test("a value the client supplies as its own is refused except for an option", async () => {
  await assert.rejects(plan(goal(["fabric/3"]), { "g1/path_parameters:workspaceId": { from: "client", match: { displayName: "ABC" } } }), { code: "answer_not_from_person" });
  const option = await plan(goal(["fabric/40"], "create a shortcut"), { "g1/body:kind": { from: "client", value: "full" } });
  assert.equal(input(option, "g1/body:kind").state, "stated");
  assert.equal(input(option, "g1/body:kind").from, "client");
});

test("a person's answer needs their words, and a name that is not in them is refused", async () => {
  await assert.rejects(plan(goal(["fabric/3"]), { "g1/path_parameters:workspaceId": { from: "person", match: { displayName: "ABC" } } }), { code: "answer_said_required" });
  await assert.rejects(plan(goal(["fabric/3"]), { "g1/path_parameters:workspaceId": { from: "person", said: "my usual workspace", match: { displayName: "ABC" } } }), { code: "answer_not_stated" });
  await assert.rejects(plan(goal(["fabric/3"]), { "g1/path_parameters:workspaceId": { from: "person", said: "the id ws-zzz", id: "ws-abc" } }), { code: "answer_not_stated" });
  await assert.rejects(plan(goal(["fabric/3"]), { "g1/path_parameters:workspaceId": { from: "person", said: "ABC", match: { name: "ABC" } } }), { code: "answer_form_invalid" });
});

test("an answer for a ref the plan never returned is refused, and an unknown goal operation is named", async () => {
  await assert.rejects(plan(goal(["fabric/3"]), { "g9/path_parameters:x": { from: "person", said: "x", value: "x" } }), { code: "answer_ref_unknown" });
  await assert.rejects(plan(goal(["fabric/999"])), { code: "goal_operation_unknown" });
});

test("value sources that are unavailable refuse planning with their reason", async () => {
  await assert.rejects(buildPlan(planningCorpus({ status: "unavailable" }), parsePlanRequest({ goal: goal(["fabric/3"]) })), { code: "value_sources_unavailable", message: "no rules" });
});

test("one record may be named by any member its source lists, a nested one by its dotted name, and by no other", async () => {
  const asked = await plan(goal(["fabric/71"], "delete the MySql connection"));
  const forms = asked.questions.find((question) => question.ref === "g1/path_parameters:connectionId").answer_forms;
  assert.deepEqual(forms.match, ["displayName", "connectionDetails.path", "connectionDetails.type"]);
  const byType = { "g1/path_parameters:connectionId": { from: "person", said: "the MySql connection", match: { "connectionDetails.type": "MySql" } } };
  const result = await plan(goal(["fabric/71"], "delete the MySql connection"), byType);
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/path_parameters:connectionId").binding, { kind: "select", step: "g1/path_parameters:connectionId", match: { "response:value[].connectionDetails.type": "MySql" } });
  const both = await plan(goal(["fabric/71"], "delete the MySql connection named CTU TPCDS"), { "g1/path_parameters:connectionId": { from: "person", said: "the MySql connection named CTU TPCDS", match: { "connectionDetails.type": "MySql", displayName: "CTU TPCDS" } } });
  assert.deepEqual(input(both, "g1/path_parameters:connectionId").binding.match, { "response:value[].connectionDetails.type": "MySql", "response:value[].displayName": "CTU TPCDS" });
  await assert.rejects(plan(goal(["fabric/71"], "delete the MySql connection"), { "g1/path_parameters:connectionId": { from: "person", said: "the connection", match: { "connectionDetails.type": "MySql" } } }), { code: "answer_not_stated" });
  await assert.rejects(plan(goal(["fabric/71"], "delete the personal connection"), { "g1/path_parameters:connectionId": { from: "person", said: "the PersonalCloud connection", match: { connectivityType: "PersonalCloud" } } }), (error) => {
    assert.equal(error.code, "answer_form_invalid");
    assert.match(error.message, /displayName, connectionDetails\.path, connectionDetails\.type/u);
    return true;
  });
});

test("a member with allowed values that the source offers to narrow by is accepted in a match answer", async () => {
  const asked = await plan(goal(["fabric/24"], "update the Sales report in workspace ABC"), { "g1/path_parameters:workspaceId": moveAnswers["g1/path_parameters:workspaceId"] });
  const forms = asked.questions.find((question) => question.ref === "g1/path_parameters:itemId").answer_forms;
  assert.deepEqual(forms.narrow_by.map((entry) => entry.member), ["type"]);
  const result = await plan(goal(["fabric/24"], "update the Sales report in workspace ABC"), {
    "g1/path_parameters:workspaceId": moveAnswers["g1/path_parameters:workspaceId"],
    "g1/path_parameters:itemId": { from: "person", said: "the Sales report", match: { displayName: "Sales", type: "report" } },
  });
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/path_parameters:itemId").binding.match, { "response:value[].displayName": "Sales", "response:value[].type": "report" });
});

test("a value taken from each record of a set may be any member the record can be named by", async () => {
  const everyBlob = { "g1/path_parameters:connectionId": { from: "person", said: "every AzureBlobs connection", set: { where: { "connectionDetails.type": "AzureBlobs" } } } };
  const asked = await plan(goal(["fabric/74"], "note on every AzureBlobs connection its path"), everyBlob);
  assert.deepEqual(asked.questions.find((question) => question.ref === "g1/body:note").answer_forms.from_record, { set: "g1/path_parameters:connectionId", members: ["displayName", "connectionDetails.path", "connectionDetails.type", "connectivityType"] });
  const result = await plan(goal(["fabric/74"], "note on every AzureBlobs connection its path"), { ...everyBlob, "g1/body:note": { from: "person", said: "its path", from_record: { set: "g1/path_parameters:connectionId", member: "connectionDetails.path" } } });
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/body:note").binding, { kind: "from_record", set: "g1/path_parameters:connectionId", member: "response:value[].connectionDetails.path" });
});

test("a fixed value the person names maps to the allowed value, and an unmappable word becomes a question", async () => {
  const mapped = await plan(goal(["fabric/2"], "list the pipelines in ABC"), {
    "g1/path_parameters:workspaceId": { from: "person", said: "ABC", match: { displayName: "ABC" } },
    "g1/query_parameters:type": { from: "person", said: "the pipelines", value: "pipeline" },
  });
  assert.deepEqual(input(mapped, "g1/query_parameters:type").binding, { kind: "value", value: "DataPipeline" });
  const ambiguous = await plan(goal(["fabric/2"], "list the models in ABC"), {
    "g1/path_parameters:workspaceId": { from: "person", said: "ABC", match: { displayName: "ABC" } },
    "g1/query_parameters:type": { from: "person", said: "the models", value: "model" },
  });
  assert.equal(ambiguous.runnable, false);
  assert.equal(ambiguous.questions[0].ref, "g1/query_parameters:type");
  assert.ok(ambiguous.questions[0].answer_forms.values.includes("SemanticModel"));
});

test("choices, single allowed values, external gaps and other gaps each get their own state", async () => {
  const open = await plan(goal(["fabric/40"], "create a shortcut"));
  assert.equal(input(open, "g1/body:role").state, "fixed");
  assert.deepEqual(input(open, "g1/body:role").binding, { kind: "value", value: "Owner" });
  assert.ok(open.questions.some((question) => question.ref === "g1/choice:body:target" && question.kind === "choice"));
  assert.equal(input(open, "g1/body:target.a.path").state, "awaiting_choice");
  const principal = open.questions.find((question) => question.ref === "g1/body:principal.id");
  assert.equal(principal.answer_forms.gap, "external:microsoft-entra");
  assert.equal(input(open, "g1/body:note").state, "left_out");
  const chosen = await plan(goal(["fabric/40"], "create a shortcut to a"), {
    "g1/choice:body:target": { from: "person", said: "branch a", branch: "a" },
    "g1/body:principal.id": { from: "person", said: "object id 0000-1111", value: "0000-1111" },
  });
  assert.equal(input(chosen, "g1/body:target.a.path").required, true);
  assert.equal(input(chosen, "g1/body:target.a.path").state, "unresolved");
  assert.equal(input(chosen, "g1/body:target.b.location").state, "not_chosen");
  assert.equal(chosen.questions[0].answer_forms.existing, "onelake-path");
  await assert.rejects(plan(goal(["fabric/40"], "x"), { "g1/body:principal.id": { from: "person", said: "someone", value: "0000-1111" } }), { code: "answer_not_stated" });
  const blocked = await plan(goal(["fabric/41"], "run it"));
  assert.equal(blocked.runnable, false);
  assert.match(blocked.blocked[0].detail, /allowed-values-not-in-contract/u);
});

test("several goal operations repeat per record only when each is tied to the set", async () => {
  const base = {
    "g1/path_parameters:groupId": { from: "person", said: "from workspace ABC", match: { name: "ABC" } },
    "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
    "g1/body:targetWorkspaceId": { from: "person", said: "to workspace XYZ", match: { name: "XYZ" } },
  };
  const untied = await plan(goal(["power-bi/10", "power-bi/12"], "move every report from ABC to XYZ"), base);
  assert.equal(untied.runnable, false);
  const reportQuestion = untied.questions.find((question) => question.ref === "g2/path_parameters:reportId");
  assert.equal(reportQuestion.answer_forms.same_as[0], "g1/path_parameters:reportId");
  const name = untied.questions.find((question) => question.ref === "g1/body:name");
  assert.deepEqual(name.answer_forms.from_record, { set: "g1/path_parameters:reportId", members: ["name"] });
  const tied = await plan(goal(["power-bi/10", "power-bi/12"], "move every report from ABC to XYZ"), {
    ...base,
    "g1/body:name": { from: "person", said: "keep their names", from_record: { set: "g1/path_parameters:reportId", member: "name" } },
    "g2/path_parameters:groupId": { from: "person", said: "move", same_as: "g1/path_parameters:groupId" },
    "g2/path_parameters:reportId": { from: "person", said: "move", same_as: "g1/path_parameters:reportId" },
  });
  assert.equal(tied.runnable, true);
  assert.deepEqual(tied.set, { ref: "g1/path_parameters:reportId", step: "g1", fills: false });
  assert.equal(tied.steps.find((step) => step.key === "g2").repeat, "g1/path_parameters:reportId");
  assert.deepEqual(input(tied, "g1/body:name").binding, { kind: "from_record", set: "g1/path_parameters:reportId", member: "response:value[].name" });
  await assert.rejects(plan(goal(["power-bi/10"], "clone"), { ...base, "g1/body:name": { from: "person", said: "keep", from_record: { set: "g1/path_parameters:reportId", member: "id" } } }), { code: "answer_form_invalid" });
});

const everyReport = {
  "g1/path_parameters:groupId": { from: "person", said: "every workspace", set: "all" },
  "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
};

test("a set whose list is read for each record of another set is planned inside it, whichever answer comes first", async () => {
  const nested = await plan(goal(["power-bi/10"], "clone every report of every workspace"), { ...everyReport, "g1/body:name": { from: "person", said: "name each copy after its workspace", from_record: { set: "g1/path_parameters:groupId", member: "name" } } });
  assert.equal(nested.runnable, true);
  assert.deepEqual(nested.set, { ref: "g1/path_parameters:reportId", step: "g1", fills: false, outer: "g1/path_parameters:groupId" });
  assert.deepEqual(input(nested, "g1/path_parameters:reportId/path_parameters:groupId").binding, { kind: "context", ref: "g1/path_parameters:groupId" });
  assert.deepEqual(input(nested, "g1/body:name").binding, { kind: "from_record", set: "g1/path_parameters:groupId", member: "response:value[].name" });
  const order = nested.steps.map((step) => step.key);
  assert.ok(order.indexOf("g1/path_parameters:groupId") < order.indexOf("g1/path_parameters:reportId"));
  assert.equal(nested.steps.find((step) => step.key === "g1").repeat, "g1/path_parameters:reportId");
  const reversed = await plan(goal(["power-bi/12"], "delete every report of every workspace"), Object.fromEntries(Object.entries(everyReport).reverse()));
  assert.deepEqual(reversed.set, { ref: "g1/path_parameters:reportId", step: "g1", fills: false, outer: "g1/path_parameters:groupId" });
  const asked = await plan(goal(["power-bi/10"], "clone every report of every workspace"), everyReport);
  assert.deepEqual(asked.questions.find((question) => question.ref === "g1/body:name").answer_forms.from_record, { set: "g1/path_parameters:reportId", members: ["name"], outer: { set: "g1/path_parameters:groupId", members: ["name"] } });
});

test("separate goals can select their own records while a nested selection keeps its input and condition rules", async () => {
  const named = { from: "person", said: "in ABC", match: { name: "ABC" } };
  const separate = await plan(goal(["power-bi/12", "power-bi/12"], "delete every report in ABC twice"), {
    "g1/path_parameters:groupId": named, "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
    "g2/path_parameters:groupId": named, "g2/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
  });
  assert.deepEqual(separate.sets.map((set) => set.ref), ["g1/path_parameters:reportId", "g2/path_parameters:reportId"]);
  const clone = goal(["power-bi/10"], "clone the reports to other workspaces");
  const inputs = {
    "g1/path_parameters:groupId": named,
    "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
    "g1/body:targetWorkspaceId": { from: "person", said: "every destination", set: "all" },
    "g1/body:name": { from: "person", said: "copy", value: "copy" },
  };
  const ambiguous = await plan(clone, inputs);
  assert.equal(ambiguous.runnable, false);
  const question = ambiguous.questions.find((entry) => entry.answer_forms.value?.pairs);
  assert.ok(question);
  const pairs = [{ parent: "Sales", child: "West" }, { parent: "Costs", child: "East" }];
  const clarified = await plan(clone, { ...inputs, [question.ref]: { from: "person", said: "Sales to West and Costs to East", value: pairs } });
  assert.equal(clarified.runnable, true);
  assert.deepEqual(clarified.set.relations[0].pairs, pairs);
  const nested = await plan(goal(["fabric/3"], "move every report of every workspace"), {
    "g1/path_parameters:workspaceId": { from: "person", said: "every workspace", set: "all" },
    "g1/body:items": { from: "person", said: "every report", set: { where: { type: "report" } } },
  });
  assert.equal(nested.runnable, true);
  assert.equal(nested.set.outer, "g1/path_parameters:workspaceId");
  assert.equal(nested.set.fills, true);
  assert.equal((await plan(goal(["fabric/77"], "remove every assignment granted in folder Archive from every workspace"), {
    "g1/path_parameters:workspaceId": { from: "person", said: "every workspace", set: "all" },
    "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said: "granted in folder Archive", set: { where: { "grant.origin.folderId": { match: { displayName: "Archive" } } } } },
  })).runnable, true);
  const unfinished = await plan(goal(["fabric/3", "fabric/3"]), { ...moveAnswers });
  assert.ok(unfinished.questions.some((question) => question.ref.startsWith("g2/")));
});

const kellySaid = "remove kelly@example.com from the role assignments of every workspace";
const kelly = { from: "person", said: kellySaid, set: { where: { "principal.userDetails.userPrincipalName": "kelly@example.com" } } };

test("a set question offers members three and more levels deep by their short member, with an external identity marked as a gap", async () => {
  const result = await plan(goal(["fabric/77"], kellySaid));
  const offered = setOf(result, "g1/path_parameters:workspaceRoleAssignmentId").conditions;
  assert.deepEqual(offered.filter((condition) => condition.member.split(".").length > 2), [
    { member: "principal.userDetails.userPrincipalName", compare: "value", operators: text, groups: ["all_of", "$or"] },
    { member: "principal.groupDetails.groupType", compare: "value", operators: text, groups: ["all_of", "$or"] },
    { member: "principal.servicePrincipalDetails.aadAppId", compare: "identity", groups: ["$or"], operators: several, gap: "external:microsoft-entra" },
    { member: "grant.origin.channel.review.state", compare: "fixed_values", groups: ["$or"], operators: several, values: ["Direct", "Inherited"] },
    { member: "grant.origin.folderId", compare: "identity", groups: ["$or"], operators: several },
  ]);
});

test("a condition on a deep member is bound as stated for one named workspace and for every workspace, and refused when not stated", async () => {
  const one = await plan(goal(["fabric/77"], kellySaid), { "g1/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": kelly });
  assert.equal(one.runnable, true);
  assert.deepEqual(one.set, { ref: "g1/path_parameters:workspaceRoleAssignmentId", step: "g1", fills: false });
  assert.deepEqual(input(one, "g1/path_parameters:workspaceRoleAssignmentId").binding.where, [{ member: "response:value[].principal.userDetails.userPrincipalName", compare: "value", applied: "after-reading", ref: "g1/path_parameters:workspaceRoleAssignmentId/where:principal.userDetails.userPrincipalName", value: "kelly@example.com" }]);
  const every = await plan(goal(["fabric/77"], kellySaid), { "g1/path_parameters:workspaceId": { from: "person", said: "every workspace", set: "all" }, "g1/path_parameters:workspaceRoleAssignmentId": kelly });
  assert.equal(every.runnable, true);
  assert.deepEqual(every.set, { ref: "g1/path_parameters:workspaceRoleAssignmentId", step: "g1", fills: false, outer: "g1/path_parameters:workspaceId" });
  const deep = await plan(goal(["fabric/77"], "every inherited assignment of app 00000000-0000-0000-0000-00000000aaaa in ABC"), {
    "g1/path_parameters:workspaceId": { from: "person", said: "in ABC", match: { displayName: "ABC" } },
    "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said: "every inherited assignment of app 00000000-0000-0000-0000-00000000aaaa", set: { where: { "grant.origin.channel.review.state": "inherited", "principal.servicePrincipalDetails.aadAppId": "00000000-0000-0000-0000-00000000aaaa" } } },
  });
  assert.deepEqual(input(deep, "g1/path_parameters:workspaceRoleAssignmentId").binding.where.map((condition) => [condition.member, condition.value]), [["response:value[].grant.origin.channel.review.state", "Inherited"], ["response:value[].principal.servicePrincipalDetails.aadAppId", "00000000-0000-0000-0000-00000000aaaa"]]);
  await assert.rejects(plan(goal(["fabric/77"], "remove that person"), { "g1/path_parameters:workspaceId": { from: "person", said: "in ABC", match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": { ...kelly, said: "remove that person" } }), { code: "answer_not_stated" });
});

test("a value an earlier goal operation returns is handed over, with its state where the corpus states one", async () => {
  const created = await plan(goal(["fabric/20", "fabric/21"], "create workspace Lab and describe it"), { "g1/body:displayName": { from: "person", said: "create workspace Lab", value: "Lab" } });
  assert.deepEqual(input(created, "g2/path_parameters:workspaceId").binding, { kind: "hand_over", step: "g1", returns: "response:id" });
  assert.equal(created.runnable, true);
  assert.deepEqual(created.proposed, [{ ref: "g2/path_parameters:workspaceId", step: "g1", returns: "response:id", list: "/v1/workspaces", override: { match: ["displayName"], id: "id" } }]);
  const overridden = await plan(goal(["fabric/20", "fabric/21"], "create workspace Lab and describe workspace ABC"), {
    "g1/body:displayName": { from: "person", said: "create workspace Lab", value: "Lab" },
    "g2/path_parameters:workspaceId": { from: "person", said: "describe workspace ABC", match: { displayName: "ABC" } },
  });
  assert.equal(input(overridden, "g2/path_parameters:workspaceId").binding.kind, "select");
  assert.deepEqual(overridden.proposed, []);
  const scan = await plan(goal(["power-bi/30", "power-bi/31"], "scan and wait"), { "g1/body:label": { from: "person", said: "label nightly", value: "nightly" } });
  const handle = input(scan, "g2/path_parameters:scanId");
  assert.equal(handle.state, "supplied_by_step");
  assert.equal(handle.binding.state.operation, "power-bi/31");
});

test("a handle's producer is called on the resources its consumer names, so the person is asked once", async () => {
  const open = await plan(goal(["power-bi/32", "power-bi/34"], "export report Sales from ABC and fetch the file"));
  assert.deepEqual(open.questions.map((question) => question.ref).sort(), ["g2/path_parameters:groupId", "g2/path_parameters:reportId"]);
  assert.deepEqual(input(open, "g1/path_parameters:groupId").binding, { kind: "context", ref: "g2/path_parameters:groupId" });
  assert.deepEqual(input(open, "g1/body:format").binding, { kind: "value", value: "PDF" });
  const stated = await plan(goal(["power-bi/32", "power-bi/34"], "export report Sales from ABC and fetch the file"), {
    "g2/path_parameters:groupId": { from: "person", said: "from ABC", match: { name: "ABC" } },
    "g2/path_parameters:reportId": { from: "person", said: "report Sales", match: { name: "Sales" } },
  });
  assert.equal(stated.runnable, true);
  const order = stated.steps.map((step) => step.key);
  assert.ok(order.indexOf("g2/path_parameters:reportId") < order.indexOf("g1"));
  assert.equal(input(stated, "g2/path_parameters:exportId").binding.state.operation, "power-bi/33");
});

test("a lookup or set list takes no optional input from an answer, so nothing can narrow what is read", async () => {
  await assert.rejects(plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:items/query_parameters:type": { from: "client", value: "Report" } }), { code: "answer_ref_unknown" });
  await assert.rejects(plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:items/query_parameters:type": { from: "person", said: "reports", value: "Report" } }), { code: "answer_ref_unknown" });
});

test("same_as joins only inputs read from the same list, and only those are offered", async () => {
  const base = {
    "g1/path_parameters:groupId": { from: "person", said: "from workspace ABC", match: { name: "ABC" } },
    "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
  };
  await assert.rejects(plan(goal(["power-bi/10"], "clone"), { ...base, "g1/body:targetWorkspaceId": { from: "person", said: "same as the report", same_as: "g1/path_parameters:reportId" } }), { code: "answer_form_invalid" });
  const untied = await plan(goal(["power-bi/10", "power-bi/12"], "move every report"), base);
  assert.deepEqual(untied.questions.find((question) => question.ref === "g2/path_parameters:reportId").answer_forms.same_as, ["g1/path_parameters:reportId"]);
  assert.deepEqual(untied.questions.find((question) => question.ref === "g2/path_parameters:groupId").answer_forms.same_as, ["g1/path_parameters:groupId"]);
});

test("an identity condition given as an id is compared with the record as stated, and one given by name resolves through its list, each shown in the binding", async () => {
  const result = await plan(goal(["fabric/3"], "move everything in folder f-1"), { ...moveAnswers, "g1/body:items": { from: "person", said: "everything in folder f-1", set: { where: { folderId: "f-1" } } } });
  assert.equal(result.steps.find((entry) => entry.key === "g1/body:items/where:folderId"), undefined);
  assert.deepEqual(input(result, "g1/body:items").binding.where, [{ member: "response:value[].folderId", compare: "identity", applied: "after-reading", ref: "g1/body:items/where:folderId", value: "f-1" }]);
  const named = await plan(goal(["fabric/3"], "move everything in folder Q1"), { ...moveAnswers, "g1/body:items": { from: "person", said: "everything in folder Q1", set: { where: { folderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(named.steps.find((entry) => entry.key === "g1/body:items/where:folderId").operation, "fabric/4");
  assert.deepEqual(input(named, "g1/body:items").binding.where[0].match, { displayName: "Q1" });
  await assert.rejects(plan(goal(["fabric/3"], "move everything"), { ...moveAnswers, "g1/body:items": { from: "person", said: "everything in that folder", set: { where: { folderId: "f-1" } } } }), { code: "answer_not_stated" });
});

test("a derived discriminator is set by the plan from the branch the members choose", async () => {
  const chosen = await plan(goal(["fabric/42"], "reference item 1 in workspace 2"), {
    "g1/body:ref.itemId": { from: "person", said: "item 1", value: "1" },
    "g1/body:ref.workspaceId": { from: "person", said: "workspace 2", value: "2" },
  });
  assert.equal(chosen.runnable, true);
  assert.deepEqual(input(chosen, "g1/body:ref.referenceType"), { ref: "g1/body:ref.referenceType", step: "g1", member: "body:ref.referenceType", kind: "fixed_values", required: false, state: "fixed", binding: { kind: "value", value: "ById" } });
  const absent = await plan(goal(["fabric/42"], "nothing"));
  assert.equal(input(absent, "g1/body:ref.referenceType").state, "left_out");
});

test("an input whose list lives in My workspace when left empty blocks the plan instead of asking", async () => {
  const empty = await plan(goal(["fabric/43"], "clone onto dashboard Main"), { "g1/body:targetDashboardId": { from: "person", said: "dashboard Main", match: { displayName: "Main" } } });
  assert.equal(empty.runnable, false);
  assert.equal(empty.questions.length, 0);
  assert.match(empty.blocked[0].detail, /g1\/body:targetGroupId.*My workspace/u);
  assert.equal(input(empty, "g1/body:targetGroupId").state, "left_out");
  const named = await plan(goal(["fabric/43"], "clone onto dashboard Main in workspace ABC"), {
    "g1/body:targetDashboardId": { from: "person", said: "dashboard Main", match: { displayName: "Main" } },
    "g1/body:targetGroupId": { from: "person", said: "workspace ABC", match: { name: "ABC" } },
  });
  assert.equal(named.runnable, true);
});

test("plan questions carry no value-directory guidance", async () => {
  const result = await plan(goal(["fabric/3"]));
  assert.ok(result.questions.every((question) => !Object.hasOwn(question, "guidance")));
});

test("a hand-over binds the consumer's other inputs to the producer, and an entry with unbound inputs is not used", async () => {
  const create = { "g1/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } }, "g1/body:displayName": { from: "person", said: "called Lab", value: "Lab" } };
  const bound = await plan(goal(["fabric/23", "fabric/24"], "create Lab in ABC and describe it"), create);
  assert.equal(bound.runnable, true);
  assert.deepEqual(input(bound, "g2/path_parameters:itemId").binding, { kind: "hand_over", step: "g1", returns: "response:id" });
  assert.deepEqual(input(bound, "g2/path_parameters:workspaceId").binding, { kind: "context", ref: "g1/path_parameters:workspaceId" });
  const unbound = await plan(goal(["fabric/23", "fabric/25"], "create Lab in ABC and rename it"), create);
  assert.equal(input(unbound, "g2/path_parameters:itemId").state, "unresolved");
  assert.ok(unbound.questions.some((question) => question.ref === "g2/path_parameters:itemId"));
});

test("a producer whose result is fetched by another operation names that follow-up instead of fetching it", async () => {
  const answers = { "g1/path_parameters:groupId": { from: "person", said: "from ABC", match: { name: "ABC" } }, "g1/path_parameters:reportId": { from: "person", said: "report Sales", match: { name: "Sales" } } };
  const alone = await plan(goal(["power-bi/32"], "export report Sales from ABC"), answers);
  assert.equal(alone.follow_ups.length, 1);
  assert.deepEqual({ ...alone.follow_ups[0], result_context: undefined }, { step: "g1", operation: "power-bi/32", state_operation: "power-bi/33", result_operation: "power-bi/34", result_context: undefined, evidence: "fetch the file after success" });
  const both = await plan(goal(["power-bi/32", "power-bi/34"], "export and fetch"), { "g2/path_parameters:groupId": answers["g1/path_parameters:groupId"], "g2/path_parameters:reportId": answers["g1/path_parameters:reportId"] });
  assert.deepEqual(both.follow_ups, []);
});

test("a plan whose goal or lookup would go through a retired operation is refused with the retirement message", async () => {
  const base = planningCorpus();
  const retiredMessage = "fabric/1 (Workspaces_List) was retired by Microsoft. Use fabric/46 (Stages_List) instead.";
  const retiring = { ...base, operation: (id) => id === "fabric/1" ? { ...base.operation(id), retired: retiredMessage } : base.operation(id) };
  const answers = { "g1/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } } };
  await assert.rejects(buildPlan(retiring, parsePlanRequest({ goal: goal(["fabric/2"]), answers })), { code: "operation_retired", message: retiredMessage });
  await assert.rejects(buildPlan(retiring, parsePlanRequest({ goal: goal(["fabric/1"]) })), { code: "operation_retired", message: retiredMessage });
  const live = await buildPlan(base, parsePlanRequest({ goal: goal(["fabric/2"]), answers }));
  assert.ok(live.steps.some((step) => step.operation === "fabric/1"));
});

test("a set question offers top-level and nested text value conditions by their short member", async () => {
  const result = await plan(goal(["fabric/3"]));
  const items = result.questions.find((question) => question.ref === "g1/body:items");
  assert.equal(items.answer_forms.set.conditions_in, "fabric/2");
  assert.equal(items.answer_forms.set.conditions, undefined);
  const values = setOf(result, "g1/body:items").conditions.filter((condition) => condition.compare === "value");
  assert.deepEqual(values, ["displayName", "configuredBy", "connectionDetails.type", "tags[].displayName", "users[].identifier", "subscriptions[].title", "subscriptions[].users[].identifier", "subscriptions[].users[].role", "admins[]"]
    .map((member) => ({ member, compare: "value", operators: text, groups: ["all_of", "$or"] })));
});

test("a nested value condition is kept as stated, compared after reading, never bound as a filter, and refused when not stated", async () => {
  const said = "every item whose connection type is SQL";
  const answers = { ...moveAnswers, "g1/body:items": { from: "person", said, set: { where: { "connectionDetails.type": "SQL" } } } };
  const result = await plan(goal(["fabric/3"], said), answers);
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/body:items").binding.where, [{ member: "response:value[].connectionDetails.type", compare: "value", applied: "after-reading", ref: "g1/body:items/where:connectionDetails.type", value: "SQL" }]);
  assert.equal(input(result, "g1/body:items/query_parameters:type"), undefined);
  const unstated = { ...moveAnswers, "g1/body:items": { from: "person", said: "every item of that kind", set: { where: { "connectionDetails.type": "SQL" } } } };
  await assert.rejects(plan(goal(["fabric/3"], "every item of that kind"), unstated), { code: "answer_not_stated" });
});

test("a condition inside an array is offered and bound by its short member with the array marker, and must be stated", async () => {
  const said = "move every item tagged Finance";
  const answers = { ...moveAnswers, "g1/body:items": { from: "person", said, set: { where: { "tags[].displayName": "Finance" } } } };
  const result = await plan(goal(["fabric/3"], said), answers);
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/body:items").binding.where, [{ member: "response:value[].tags[].displayName", compare: "value", applied: "after-reading", ref: "g1/body:items/where:tags[].displayName", value: "Finance" }]);
  const unstated = { ...moveAnswers, "g1/body:items": { from: "person", said: "move every item with that tag", set: { where: { "tags[].displayName": "Finance" } } } };
  await assert.rejects(plan(goal(["fabric/3"], "move every item with that tag"), unstated), { code: "answer_not_stated" });
});

test("several conditions inside one array, at any depth, and an array of single values are bound as stated", async () => {
  const ask = (where, said) => plan(goal(["fabric/3"], said), { ...moveAnswers, "g1/body:items": { from: "person", said, set: { where } } });
  const owner = await ask({ "users[].identifier": "ann@example.com", "users[].accessRight": "Owner" }, "every item where ann@example.com is Owner");
  assert.equal(owner.runnable, true);
  assert.deepEqual(input(owner, "g1/body:items").binding.where.map((condition) => condition.member), ["response:value[].users[].identifier", "response:value[].users[].accessRight"]);
  const nested = await ask({ "subscriptions[].title": "Weekly", "subscriptions[].users[].identifier": "ann@example.com", "admins[]": "bob@example.com" }, "every item with the Weekly subscription for ann@example.com that bob@example.com administers");
  assert.equal(nested.runnable, true);
  assert.equal(input(nested, "g1/body:items").binding.where.length, 3);
});

const lastUsed = "connectionRecency.lastCredentialUsedDateTime";

function connectionSet(where, said = "every connection not used since January") {
  return plan(goal(["fabric/71"], "delete every connection not used since January"), { "g1/path_parameters:connectionId": { from: "person", said, set: { where } } });
}

function tests(result) {
  return input(result, "g1/path_parameters:connectionId").binding.where.map((condition) => [condition.member, condition.compare, condition.tests, condition.or_absent, condition.applied]);
}

test("a date condition takes a bound the person did not say literally and carries it in the binding", async () => {
  const result = await connectionSet({ [lastUsed]: { before: "2026-01-01" } });
  assert.equal(result.runnable, true);
  assert.deepEqual(tests(result), [["response:value[].connectionRecency.lastCredentialUsedDateTime", "date", [{ operator: "before", operand: "2026-01-01" }], undefined, "after-reading"]]);
  assert.equal(input(result, "g1/path_parameters:connectionId").said, "every connection not used since January");
  const moment = await connectionSet({ [lastUsed]: { after: "2026-01-01T06:00:00+02:00" } });
  assert.deepEqual(tests(moment)[0][2], [{ operator: "after", operand: "2026-01-01T06:00:00+02:00" }]);
});

test("a range, absent and or_absent are accepted, and a number condition takes below and above", async () => {
  const range = await connectionSet({ [lastUsed]: { after: "2023-12-31", before: "2025-01-01" } }, "used in 2024");
  assert.deepEqual(tests(range)[0][2], [{ operator: "after", operand: "2023-12-31" }, { operator: "before", operand: "2025-01-01" }]);
  const never = await connectionSet({ [lastUsed]: { absent: true } }, "never used");
  assert.deepEqual(tests(never)[0].slice(2, 4), [[{ operator: "absent", operand: true }], undefined]);
  const either = await connectionSet({ [lastUsed]: { before: "2026-01-01", or_absent: true } });
  assert.deepEqual(tests(either)[0].slice(2, 4), [[{ operator: "before", operand: "2026-01-01" }], true]);
  const numbers = await connectionSet({ usageCount: { above: 2, below: 10 } }, "used between 3 and 9 times");
  assert.deepEqual(tests(numbers), [["response:value[].usageCount", "number", [{ operator: "above", operand: 2 }, { operator: "below", operand: 10 }], undefined, "after-reading"]]);
  assert.notEqual(either.plan_sha256, never.plan_sha256);
});

test("a date or number condition refuses a bare value, a foreign operator, two bounds on one side and an unreadable bound", async () => {
  const refused = async (where, pattern) => assert.rejects(connectionSet(where), (error) => error.code === "answer_form_invalid" && pattern.test(error.message));
  await refused({ [lastUsed]: "2026-01-01" }, /before, after, absent/u);
  await refused({ [lastUsed]: { below: 3 } }, /takes only: before, after, absent/u);
  await refused({ [lastUsed]: { contains: "2026" } }, /takes only/u);
  await refused({ [lastUsed]: {} }, /before, after, absent/u);
  await refused({ [lastUsed]: { before: "January" } }, /YYYY-MM-DD/u);
  await refused({ [lastUsed]: { before: "2026-02-31T25:00:00Z" } }, /YYYY-MM-DD/u);
  await refused({ [lastUsed]: { absent: true, or_absent: true } }, /or_absent/u);
  await refused({ [lastUsed]: { absent: false } }, /absent/u);
  await refused({ [lastUsed]: { before: "2026-01-01", or_absent: false } }, /or_absent/u);
  await refused({ usageCount: { above: "3" } }, /JSON number/u);
  await refused({ usageCount: 3 }, /below, above, absent/u);
  await refused({ displayName: { before: "2026-01-01" } }, /one value/u);
});

test("a bound answered on the condition's own ref is read the same way, and the question lists each condition's operators", async () => {
  const result = await plan(goal(["fabric/71"], "delete every connection not used since January"), {
    "g1/path_parameters:connectionId": { from: "person", said: "every connection not used since January", set: { where: { [lastUsed]: { before: "2025-01-01" } } } },
    [`g1/path_parameters:connectionId/where:${lastUsed}`]: { from: "person", said: "I mean January this year", value: { before: "2026-01-01", or_absent: true } },
  });
  assert.deepEqual(tests(result)[0].slice(2, 4), [[{ operator: "before", operand: "2026-01-01" }], true]);
  const asked = await plan(goal(["fabric/71"], "delete connections"));
  const conditions = setOf(asked, "g1/path_parameters:connectionId").conditions;
  assert.match(setOf(asked, "g1/path_parameters:connectionId").bounds, /Bounds are exclusive.*whole day in UTC.*"or_absent": true beside a bound adds them/u);
  assert.deepEqual(asked.lists["fabric/70"].forms, ["absent", "several_values", "fragment", "bounds", "expressions"]);
  assert.deepEqual(conditions.find((condition) => condition.member === lastUsed), { member: lastUsed, compare: "date", operators: ["before", "after", "absent", "present"], or_absent: true, groups: ["$or"] });
  assert.deepEqual(conditions.find((condition) => condition.member === "usageCount"), { member: "usageCount", compare: "number", operators: ["below", "above", "absent", "present", "equal", "at_least", "at_most"], or_absent: true, groups: ["$or"] });
  assert.deepEqual(conditions.find((condition) => condition.member === "displayName"), { member: "displayName", compare: "value", operators: text, groups: ["all_of", "$or"] });
});

const datasetRef = "g1/path_parameters:datasetId";
const inGroup = { "g1/path_parameters:groupId": { from: "person", said: "in workspace ABC", match: { name: "ABC" } } };

function datasetSet(where, said = "every dataset whose refresh history has a record with status Failed") {
  return plan(goal(["power-bi/184"], "refresh every dataset in workspace ABC that has a failed refresh"), { ...inGroup, [datasetRef]: { from: "person", said, set: { where } } });
}

test("a set question offers each child list of the records as one row, and expand gives that list's own conditions", async () => {
  const result = await plan(goal(["power-bi/184"], "refresh datasets"), inGroup);
  const set = setOf(result, datasetRef);
  assert.match(set.child_list, /at least one record/u);
  assert.match(set.child_list, /where form never means the latest/u);
  assert.match(set.child_list, /expand/u);
  const rows = set.conditions.filter((condition) => condition.compare === "child_list");
  assert.deepEqual(rows.map((condition) => condition.member), ["power-bi/183", "power-bi/186"]);
  assert.deepEqual(rows[0], { member: "power-bi/183", compare: "child_list", list: "Datasets_GetRefreshHistoryInGroup", conditions: 3 });
  const expanded = await plan(goal(["power-bi/184"], "refresh datasets"), inGroup, { expand: [{ list: set.conditions_in, child: "power-bi/183" }] });
  assert.equal(expanded.plan_sha256, result.plan_sha256);
  const offered = setOf(expanded, datasetRef).conditions.filter((condition) => condition.compare === "child_list");
  assert.deepEqual(offered[1], rows[1]);
  const history = offered[0];
  assert.equal(history.list, "Datasets_GetRefreshHistoryInGroup");
  assert.deepEqual(history.operators, ["where", "none", "count_where"]);
  assert.deepEqual(history.conditions.map((entry) => entry.member), ["refreshType", "startTime", "status"]);
  assert.ok(history.count_comparisons.includes("at_least"));
  assert.match(set.child_list, /operation_describe of that operation also shows fields under value_sources\.lists/u);
});

test("a child-list condition on power-bi/160 against its refresh history power-bi/183 gives a runnable plan", async () => {
  const result = await datasetSet({ "power-bi/183": { where: { status: "Failed" } } });
  assert.equal(result.runnable, true, JSON.stringify(result.blocked) + JSON.stringify(result.questions));
  const where = input(result, datasetRef).binding.where;
  assert.equal(where.length, 1);
  const childRef = `${datasetRef}/where:power-bi/183`;
  assert.deepEqual([where[0].member, where[0].compare, where[0].applied], ["response:value[].id", "child_list", "after-reading"]);
  assert.deepEqual(where[0].child, {
    step: childRef, operation: "power-bi/183", records: "response:value[]",
    where: [{ member: "response:value[].status", compare: "value", applied: "after-reading", ref: `${childRef}/where:status`, value: "Failed" }],
  });
  const step = result.steps.find((entry) => entry.key === childRef);
  assert.deepEqual([step.operation, step.role, step.effect, step.source], ["power-bi/183", "child_list", "read", undefined]);
  assert.deepEqual([...step.after].sort(), [datasetRef, "g1/path_parameters:groupId"]);
  assert.deepEqual(input(result, `${childRef}/path_parameters:datasetId`).binding, { kind: "record_member", member: "response:value[].id" });
  assert.deepEqual(input(result, `${childRef}/path_parameters:groupId`).binding, { kind: "context", ref: `${datasetRef}/path_parameters:groupId` });
  assert.equal(input(result, `${childRef}/query_parameters:$top`), undefined);
  assert.equal(result.steps.filter((entry) => entry.operation === "power-bi/160").length, 1);
});

test("a child-list condition combines with the record's own conditions and takes the child list's date, number and fixed-value forms", async () => {
  const result = await datasetSet({ isRefreshable: true, "power-bi/183": { where: { status: "Failed", refreshType: "scheduled", startTime: { after: "2026-11-01" } } } }, "every refreshable dataset with a Failed scheduled refresh this month, isRefreshable true");
  assert.equal(result.runnable, true);
  const where = input(result, datasetRef).binding.where;
  assert.deepEqual(where.map((condition) => condition.compare), ["fixed_values", "child_list"]);
  assert.deepEqual(where[1].child.where.map((condition) => [condition.member, condition.value, condition.tests]), [
    ["response:value[].status", "Failed", undefined],
    ["response:value[].refreshType", "Scheduled", undefined],
    ["response:value[].startTime", undefined, [{ operator: "after", operand: "2026-11-01" }]],
  ]);
});

test("a child-list condition refuses anything but where with stated conditions of the child list", async () => {
  const refused = async (where, pattern, code = "answer_form_invalid") => assert.rejects(datasetSet(where), (error) => error.code === code && pattern.test(error.message), JSON.stringify(where));
  await refused({ "power-bi/183": "Failed" }, /holding only where.*refreshType, startTime, status/u);
  await refused({ "power-bi/183": { where: {} } }, /at least one condition/u);
  await refused({ "power-bi/183": { latest: { status: "Failed" } } }, /holding only where/u);
  await refused({ "power-bi/183": { where: { status: "Failed" }, or_absent: true } }, /holding only where/u);
  await refused({ "power-bi/183": { where: { state: "Failed" } } }, /may name only these conditions: refreshType, startTime, status$/u);
  await refused({ "power-bi/183": { where: { requestId: "abc" } } }, /may name only these conditions: refreshType, startTime, status$/u);
  await refused({ "power-bi/183": { where: { "power-bi/183": { where: { status: "Failed" } } } } }, /may name only these conditions/u);
  await refused({ "power-bi/183": { where: { status: "Cancelled" } } }, /power-bi\/183\/where:status/u, "answer_not_stated");
  await refused({ "power-bi/999": { where: { status: "Failed" } } }, /may name only these conditions: name, isRefreshable, power-bi\/183 \(Datasets_GetRefreshHistoryInGroup\), power-bi\/186 \([^)]+\)$/u);
  await assert.rejects(plan(goal(["power-bi/184"], "refresh"), { ...inGroup, [datasetRef]: { from: "person", said: "status Failed", set: { where: { "power-bi/183": { where: { status: "Failed" } } } } }, [`${datasetRef}/where:power-bi/183`]: { from: "person", said: "Failed", value: "Failed" } }), (error) => error.code === "answer_ref_unknown");
});

test("a child list the corpus does not describe, or binds nothing of from the record, blocks the plan", async () => {
  const undescribed = await datasetSet({ "power-bi/185": { where: { name: "Failed" } } });
  assert.equal(undescribed.runnable, false);
  assert.deepEqual(undescribed.blocked.map((entry) => [entry.ref, entry.reason]), [[`${datasetRef}/where:power-bi/185`, "child_list"]]);
  assert.match(undescribed.blocked[0].detail, /power-bi\/185.*not described/u);
  const unbound = await datasetSet({ "power-bi/186": { where: { name: "Failed" } } });
  assert.equal(unbound.runnable, false);
  assert.match(unbound.blocked[0].detail, /binds no input of power-bi\/186 from the record/u);
  assert.equal(unbound.steps.some((step) => step.role === "child_list"), false);
});

const connectionRef = "g1/path_parameters:connectionId";
const typeRef = `${connectionRef}/where:connectionDetails.type`;

function typedConnections(said, where, extra = {}) {
  return plan(goal(["fabric/71"], said), { [connectionRef]: { from: "person", said, set: { where } }, ...extra });
}

function itemSet(said, where, extra = {}) {
  return plan(goal(["fabric/3"], said), { ...moveAnswers, "g1/body:items": { from: "person", said, set: { where } }, ...extra });
}

test("a condition stated with any_of gives one runnable plan that holds each value under its own ref", async () => {
  const result = await typedConnections("delete every File or Folder connection", { "connectionDetails.type": { any_of: ["File", "Folder"] } });
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  const condition = input(result, connectionRef).binding.where[0];
  assert.deepEqual([condition.member, condition.value, condition.alternatives.operator], ["response:value[].connectionDetails.type", undefined, "any_of"]);
  assert.deepEqual(condition.alternatives.of.map((alternative) => [alternative.ref, alternative.value]), [[`${typeRef}/each:0`, "File"], [`${typeRef}/each:1`, "Folder"]]);
  assert.deepEqual(result.steps.map((step) => step.key), [connectionRef, "g1"]);
});

test("a condition stated with none_of gives a runnable plan, and one condition takes one of the two forms", async () => {
  const result = await typedConnections("delete every connection except the AzureDataLakeStorage ones", { "connectionDetails.type": { none_of: ["AzureDataLakeStorage"] } });
  assert.equal(result.runnable, true);
  const condition = input(result, connectionRef).binding.where[0];
  assert.deepEqual([condition.alternatives.operator, condition.alternatives.of.map((alternative) => alternative.value)], ["none_of", ["AzureDataLakeStorage"]]);
  await assert.rejects(typedConnections("File but not Folder", { "connectionDetails.type": { any_of: ["File"], none_of: ["Folder"] } }), { code: "answer_form_invalid" });
});

test("each value of any_of and none_of must be in the person's words, as a single value must", async () => {
  await assert.rejects(typedConnections("delete every File connection", { "connectionDetails.type": { any_of: ["File", "Folder"] } }), { code: "answer_not_stated" });
  await assert.rejects(typedConnections("delete every connection except the lake ones", { "connectionDetails.type": { none_of: ["AzureDataLakeStorage"] } }), { code: "answer_not_stated" });
  const asked = await itemSet("every report", { type: { any_of: ["report", "lakehouse"] } });
  assert.equal(asked.runnable, false);
  assert.deepEqual(asked.questions.filter((question) => question.answer_forms.clarify !== undefined).map((question) => [question.answer_forms.clarify.why, [...question.answer_forms.clarify.likely].sort()]), [["The value given, \"lakehouse\", does not stand in the person's words.", ["Lakehouse", "Report"]]]);
  await assert.rejects(itemSet("everything in folder Q1", { folderId: { any_of: [{ match: { displayName: "Q1" } }, { match: { displayName: "Archive" } }] } }), { code: "answer_not_stated" });
});

test("a bare list, an empty list, a list inside a list and a modifier beside the list are refused with the form to use", async () => {
  const said = "delete every File or Folder connection";
  for (const entry of [["File", "Folder"], { any_of: [] }, { any_of: "File" }, { any_of: [["File", "Folder"]] }, { any_of: [{ none_of: ["File"] }] }, { any_of: ["File"], or_absent: true }]) {
    await assert.rejects(typedConnections(said, { "connectionDetails.type": entry }), (error) => error.code === "answer_form_invalid" && /any_of/u.test(error.message) && /none_of/u.test(error.message), JSON.stringify(entry));
  }
  await assert.rejects(itemSet("every report or lakehouse", { type: ["report", "lakehouse"] }), { code: "answer_form_invalid" });
  await assert.rejects(itemSet("everything in folder Q1 or Archive", { folderId: ["Q1", "Archive"] }), { code: "answer_form_invalid" });
  await assert.rejects(typedConnections(said, { "connectionDetails.type": { any_of: ["File", "Folder"] } }, { [`${typeRef}/each:0`]: { from: "person", said: "File or Folder", value: { any_of: ["File", "Folder"] } } }), { code: "answer_form_invalid" });
});

test("any_of on allowed values maps each word and is not sent as the list's filter, while one value still is", async () => {
  const result = await itemSet("every report or lakehouse", { type: { any_of: ["report", "lakehouse"] } });
  assert.equal(result.runnable, true);
  const condition = input(result, "g1/body:items").binding.where[0];
  assert.deepEqual(condition.alternatives.of.map((alternative) => alternative.value), ["Report", "Lakehouse"]);
  assert.equal(input(result, "g1/body:items/query_parameters:type"), undefined);
  const single = await itemSet("every report", { type: { any_of: ["report"] } });
  assert.equal(input(single, "g1/body:items/query_parameters:type"), undefined);
  const plain = await plan(goal(["fabric/3"]), moveAnswers);
  assert.deepEqual(input(plain, "g1/body:items/query_parameters:type").binding, { kind: "value", value: "Report" });
});

test("a word that maps to no allowed value is asked about at its own ref, and the answer replaces only that value", async () => {
  const said = "every report or spreadsheet";
  const asked = await itemSet(said, { type: { none_of: ["report", "spreadsheet"] } });
  assert.equal(asked.runnable, false);
  assert.deepEqual(asked.questions.map((question) => question.ref), ["g1/body:items/where:type/each:1"]);
  const answered = await itemSet(said, { type: { none_of: ["report", "spreadsheet"] } }, { "g1/body:items/where:type/each:1": { from: "person", said: "I mean lakehouse", value: "lakehouse" } });
  assert.equal(answered.runnable, true);
  assert.deepEqual(input(answered, "g1/body:items").binding.where[0].alternatives.of.map((alternative) => alternative.value), ["Report", "Lakehouse"]);
});

test("each value of an identity condition is looked up in its own step, ordered before the selection", async () => {
  const found = await itemSet("everything in folder Q1 or f-9", { folderId: { any_of: [{ match: { displayName: "Q1" } }, "f-9"] } });
  assert.equal(found.runnable, true, JSON.stringify(found.questions));
  const order = found.steps.map((step) => step.key);
  const lookups = found.steps.filter((step) => step.role === "condition");
  assert.deepEqual(lookups.map((step) => [step.key, step.operation, step.condition_match.match]), [["g1/body:items/where:folderId/each:0", "fabric/4", { "response:value[].displayName": "Q1" }]]);
  assert.ok(order.indexOf("g1/body:items/where:folderId/each:0") < order.indexOf("g1/body:items"));
  const alternatives = input(found, "g1/body:items").binding.where[0].alternatives.of;
  assert.deepEqual(alternatives.map((alternative) => [alternative.resource_step, alternative.value]), [["g1/body:items/where:folderId/each:0", undefined], [undefined, "f-9"]]);
});

test("a set question lists any_of and none_of on each condition that takes them, and says what they mean", async () => {
  const result = await plan(goal(["fabric/3"]));
  const set = setOf(result, "g1/body:items");
  assert.match(set.several_values, /a record without the field is selected too/u);
  assert.match(set.several_values, /no element has any of them/u);
  assert.ok(set.conditions.every((condition) => JSON.stringify(condition.operators) === JSON.stringify(condition.compare === "value" ? text : several)));
  const perRecord = setOf(await plan(goal(["fabric/49"], "tag items")));
  assert.equal(perRecord.several_values, undefined);
  assert.ok(perRecord.conditions.every((condition) => JSON.stringify(condition.operators) === JSON.stringify(["absent", "present"])));
  const history = setOf(await plan(goal(["power-bi/184"], "refresh datasets"), inGroup, { expand: [{ list: "power-bi/160", child: "power-bi/183" }] }), datasetRef).conditions[2];
  assert.deepEqual(history.operators, ["where", "none", "count_where"]);
});

test("several values are refused for a condition looked up for each record, and none_of is refused inside a child list", async () => {
  const perRecord = plan(goal(["fabric/49"], "tag everything in folder Q1 or Archive"), { "g1/body:items": { from: "person", said: "everything in folder Q1 or Archive", set: { where: { folderId: { any_of: [{ match: { displayName: "Q1" } }, { match: { displayName: "Archive" } }] } } } } });
  await assert.rejects(perRecord, (error) => error.code === "answer_form_invalid" && /one value only/u.test(error.message));
  const included = await datasetSet({ "power-bi/183": { where: { status: { any_of: ["Failed", "Completed"] } } } }, "every dataset with a Failed or Completed refresh");
  assert.equal(included.runnable, true);
  assert.deepEqual(input(included, datasetRef).binding.where[0].child.where[0].alternatives.of.map((alternative) => alternative.value), ["Failed", "Completed"]);
  await assert.rejects(datasetSet({ "power-bi/183": { where: { status: { none_of: ["Failed"] } } } }, "every dataset with no Failed refresh"), (error) => error.code === "answer_form_invalid" && /no record of that list/u.test(error.message));
});

test("none_of on a field inside a list of the record stands alone on that list", async () => {
  const alone = await itemSet("everything not tagged Finance, of type report", { "tags[].displayName": { none_of: ["Finance"] }, type: "report" });
  assert.equal(alone.runnable, true);
  const otherList = await itemSet("everything not tagged Finance that ann@example.com uses", { "tags[].displayName": { none_of: ["Finance"] }, "users[].identifier": "ann@example.com" });
  assert.equal(otherList.runnable, true);
  await assert.rejects(itemSet("tag id tag-oth but not tagged Finance", { "tags[].displayName": { none_of: ["Finance"] }, "tags[].id": "tag-oth" }), (error) => error.code === "answer_form_invalid" && /tags\[\]\.displayName, tags\[\]\.id/u.test(error.message));
  const included = await itemSet("tag id tag-oth and tagged Finance or Other", { "tags[].displayName": { any_of: ["Finance", "Other"] }, "tags[].id": "tag-oth" });
  assert.equal(included.runnable, true);
});

test("a nested set accepts alternatives resolved from a related list", async () => {
  const outer = { "g1/path_parameters:workspaceId": { from: "person", said: "every workspace", set: "all" } };
  const assignment = "g1/path_parameters:workspaceRoleAssignmentId";
  const own = await plan(goal(["fabric/77"], kellySaid), { ...outer, [assignment]: { from: "person", said: "everyone except kelly@example.com", set: { where: { "principal.userDetails.userPrincipalName": { none_of: ["kelly@example.com"] } } } } });
  assert.equal(own.runnable, true, JSON.stringify(own.blocked));
  assert.equal((await plan(goal(["fabric/77"], kellySaid), { ...outer, [assignment]: { from: "person", said: "granted in folder Q1", set: { where: { "grant.origin.folderId": { any_of: [{ match: { displayName: "Q1" } }] } } } } })).runnable, true);
});

const workspaceRef = "g1/path_parameters:workspaceId";
const nameRef = `${workspaceRef}/where:displayName`;
const containsTest = "delete every workspace whose name contains Test";

function workspaceSet(said, where, extra = {}) {
  return plan(goal(["fabric/22"], said), { [workspaceRef]: { from: "person", said, set: { where } }, ...extra });
}

test("a text condition stated as contains, starts_with or ends_with gives one runnable plan that holds how it is compared", async () => {
  const result = await workspaceSet(containsTest, { displayName: { contains: "Test" } });
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  assert.deepEqual(input(result, workspaceRef).binding.where, [{ member: "response:value[].displayName", compare: "value", applied: "after-reading", ref: nameRef, tests: [{ operator: "contains", operand: "Test" }] }]);
  assert.deepEqual(result.steps.map((step) => step.key), [workspaceRef, "g1"]);
  for (const operator of ["starts_with", "ends_with"]) {
    const other = await workspaceSet("delete every workspace whose name has Test at one end", { displayName: { [operator]: "test" } });
    assert.equal(other.runnable, true);
    assert.deepEqual(input(other, workspaceRef).binding.where[0].tests, [{ operator, operand: "test" }]);
  }
  const whole = await workspaceSet(containsTest, { displayName: "Test" });
  assert.deepEqual([input(whole, workspaceRef).binding.where[0].value, input(whole, workspaceRef).binding.where[0].tests], ["Test", undefined]);
});

test("a fragment that is not in the person's words at all, or stands only inside a longer word, is refused with a text of its own", async () => {
  const alone = (error) => error.code === "answer_not_stated" && /separate piece of text/u.test(error.message);
  const missing = (error) => error.code === "answer_not_stated" && /does not appear in the person's words/u.test(error.message) && !/separate piece of text/u.test(error.message);
  await assert.rejects(workspaceSet("delete every workspace", { displayName: { contains: "Test" } }), missing);
  await assert.rejects(workspaceSet(containsTest, { displayName: { contains: "e" } }), alone);
  await assert.rejects(workspaceSet(containsTest, { displayName: { starts_with: "Tes" } }), alone);
  await assert.rejects(workspaceSet("delete every workspace whose name contains Testing", { displayName: { contains: "Test" } }), alone);
  await assert.rejects(workspaceSet("delete every workspace whose name contains my-test", { displayName: { contains: "mytest" } }), missing);
  assert.equal((await workspaceSet("delete every workspace whose name contains 'TEST'.", { displayName: { contains: "Test" } })).runnable, true);
  assert.equal((await workspaceSet("delete every workspace whose name ends with -old", { displayName: { ends_with: "-old" } })).runnable, true);
  assert.equal((await workspaceSet(containsTest, { displayName: "e" })).runnable, true);
});

test("a fragment refuses any other object, and a condition that is not text or is an exact value takes none", async () => {
  const form = (pattern) => (error) => error.code === "answer_form_invalid" && pattern.test(error.message);
  for (const entry of [{ matches: "Test" }, { starts_with: "Test", ends_with: "Test" }, { contains: "" }, { contains: "  " }, { contains: 5 }, { contains: ["Test"] }, { contains: { contains: "Test" } }, { contains: "Test", or_absent: true }, {}]) {
    await assert.rejects(workspaceSet(containsTest, { displayName: entry }), form(/no wildcards or patterns\. This condition takes: starts_with, ends_with, contains/u), JSON.stringify(entry));
  }
  await assert.rejects(itemSet("every item whose type contains Report", { type: { contains: "Report" } }), form(/one value, or as an object with exactly one of these keys: absent, any_of, none_of/u));
  await assert.rejects(typedConnections("every connection used in 2026", { [lastUsed]: { contains: "2026" } }), form(/this condition takes only: before, after, absent/u));
  await assert.rejects(itemSet("every item whose folder contains Q1", { folderId: { contains: "Q1" } }), { code: "answer_form_invalid" });
  await assert.rejects(typedConnections("every connection whose time zone contains Pacific", { timeZoneId: { contains: "Pacific" } }), form(/compared as a whole/u));
  const exact = await typedConnections("every connection in Pacific Standard Time", { timeZoneId: "Pacific Standard Time" });
  assert.equal(exact.runnable, true);
});

test("a fragment answered on the condition's own ref is read the same way, and the question lists the fragment operators on text conditions only", async () => {
  const result = await workspaceSet(containsTest, { displayName: "Test" }, { [nameRef]: { from: "person", said: "I mean names that start with Test", value: { starts_with: "Test" } } });
  assert.deepEqual(input(result, workspaceRef).binding.where[0].tests, [{ operator: "starts_with", operand: "Test" }]);
  await assert.rejects(workspaceSet(containsTest, { displayName: "Test" }, { [nameRef]: { from: "person", said: "the other ones", value: { starts_with: "Test" } } }), { code: "answer_not_stated" });
  const set = setOf(await plan(goal(["fabric/71"], "delete connections")), connectionRef);
  assert.match(set.fragment, /separate piece of text/u);
  assert.match(set.fragment, /part of a name selects nothing/u);
  assert.deepEqual(set.conditions.find((condition) => condition.member === "displayName").operators, text);
  assert.deepEqual(set.conditions.find((condition) => condition.member === "timeZoneId"), { member: "timeZoneId", compare: "value", operators: several, groups: ["all_of", "$or"] });
  assert.deepEqual(set.conditions.find((condition) => condition.member === lastUsed).operators, ["before", "after", "absent", "present"]);
  const noText = setOf(await plan(goal(["fabric/49"], "tag items")));
  assert.equal(noText.conditions.some((condition) => condition.compare === "value"), noText.fragment !== undefined);
});

test("a fragment is taken as an entry of any_of and none_of, inside a list of the record and inside a child-list condition", async () => {
  const either = await typedConnections("delete every connection named Lake or whose name starts with Test", { displayName: { any_of: ["Lake", { starts_with: "Test" }] } });
  assert.equal(either.runnable, true, JSON.stringify(either.questions));
  const alternatives = input(either, connectionRef).binding.where[0].alternatives;
  assert.deepEqual(alternatives.of.map((alternative) => [alternative.ref, alternative.value, alternative.tests]), [[`${connectionRef}/where:displayName/each:0`, "Lake", undefined], [`${connectionRef}/where:displayName/each:1`, undefined, [{ operator: "starts_with", operand: "Test" }]]]);
  const except = await typedConnections("delete every connection except those whose name contains Test", { displayName: { none_of: [{ contains: "Test" }] } });
  assert.equal(except.runnable, true);
  await assert.rejects(typedConnections("delete every connection named Lake or similar", { displayName: { any_of: ["Lake", { starts_with: "Test" }] } }), { code: "answer_not_stated" });
  await assert.rejects(typedConnections("delete every connection named Lake or Test", { displayName: { any_of: ["Lake", { starts_with: "Test", contains: "Lake" }] } }), { code: "answer_form_invalid" });
  const inArray = await itemSet("every item with a tag that starts with Fin", { "tags[].displayName": { starts_with: "Fin" } });
  assert.equal(inArray.runnable, true);
  assert.deepEqual(input(inArray, "g1/body:items").binding.where[0].tests, [{ operator: "starts_with", operand: "Fin" }]);
  const inChild = await datasetSet({ "power-bi/183": { where: { status: { starts_with: "Fail" } } } }, "every dataset with a refresh whose status starts with Fail");
  assert.equal(inChild.runnable, true, JSON.stringify(inChild.questions));
  assert.deepEqual(input(inChild, datasetRef).binding.where[0].child.where[0].tests, [{ operator: "starts_with", operand: "Fail" }]);
});

const copyNeed = "copy the Sales report from workspace ABC to workspace XYZ as Sales copy";
const sourceItem = {
  "g1/path_parameters:workspaceId": { from: "person", said: "from workspace ABC", match: { displayName: "ABC" } },
  "g1/path_parameters:itemId": { from: "person", said: "the Sales report", match: { displayName: "Sales" } },
};
const target = (step) => ({
  [`${step}/path_parameters:workspaceId`]: { from: "person", said: "to workspace XYZ", match: { displayName: "XYZ" } },
  [`${step}/body:displayName`]: { from: "person", said: "as Sales copy", value: "Sales copy" },
  [`${step}/body:type`]: { from: "person", said: "the Sales report", value: "Report" },
});
const definitionLeaves = (step) => ["format", "parts[].path", "parts[].payload", "parts[].payloadType"].map((leaf) => `${step}/body:definition.${leaf}`);

test("content an earlier goal returns fills the later goal's input, is proposed, and nothing asks for it", async () => {
  const asked = await plan(goal(["fabric/365", "fabric/344"], copyNeed), sourceItem);
  assert.deepEqual(asked.questions.map((question) => question.ref).sort(), ["g2/body:displayName", "g2/body:type", "g2/path_parameters:workspaceId"]);
  const result = await plan(goal(["fabric/365", "fabric/344"], copyNeed), { ...sourceItem, ...target("g2") });
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g2/body:definition"), { ref: "g2/body:definition", step: "g2", member: "body:definition", kind: "person", required: false, state: "supplied_by_step", binding: { kind: "hand_over", step: "g1", returns: "response:definition" } });
  assert.deepEqual(result.proposed, [{ ref: "g2/body:definition", step: "g1", returns: "response:definition", content: { from: "Items_GetItemDefinition", instead: definitionLeaves("g2") } }]);
  for (const leaf of definitionLeaves("g2")) assert.equal(input(result, leaf), undefined);
  assert.deepEqual(result.optional, []);
  assert.deepEqual(result.steps.find((step) => step.key === "g2").after.includes("g1"), true);
});

test("an answer on any member of the input replaces the whole proposal, and a read that is not an earlier goal proposes nothing", async () => {
  const stated = await plan(goal(["fabric/365", "fabric/344"], copyNeed + " in the PBIR format"), { ...sourceItem, ...target("g2"), "g2/body:definition.format": { from: "person", said: "in the PBIR format", value: "PBIR" } });
  assert.equal(input(stated, "g2/body:definition"), undefined);
  assert.deepEqual(stated.proposed, []);
  assert.equal(input(stated, "g2/body:definition.format").state, "stated");
  assert.equal(input(stated, "g2/body:definition.parts[].payload").state, "left_out");
  const alone = await plan(goal(["fabric/344"], copyNeed), target("g1"));
  assert.deepEqual(alone.proposed, []);
  assert.deepEqual(alone.optional.map((entry) => entry.ref), definitionLeaves("g1"));
  const reversed = await plan(goal(["fabric/344", "fabric/365"], copyNeed), target("g1"));
  assert.equal(input(reversed, "g1/body:definition"), undefined);
  assert.equal(input(reversed, "g1/body:definition.parts[].payload").state, "left_out");
  await assert.rejects(plan(goal(["fabric/365", "fabric/344"], copyNeed), { ...sourceItem, ...target("g2"), "g2/body:definition": { from: "person", said: copyNeed, value: "x" } }), { code: "answer_ref_unknown" });
});

test("two earlier reads of the content block the input, and required content is not asked for when a read supplies it", async () => {
  const both = await plan(goal(["fabric/365", "fabric/366", "fabric/344"], copyNeed), target("g3"));
  assert.equal(input(both, "g3/body:definition").state, "blocked");
  assert.deepEqual(both.blocked.filter((entry) => entry.ref === "g3/body:definition").map((entry) => entry.reason), ["person"]);
  assert.deepEqual(both.proposed, []);
  const without = await plan(goal(["fabric/383"], "replace the definition"));
  assert.deepEqual(without.questions.map((question) => question.ref).filter((ref) => ref.includes("definition")).sort(), ["g1/body:definition.parts[].path", "g1/body:definition.parts[].payload"]);
  const supplied = await plan(goal(["fabric/365", "fabric/383"], "replace the definition"));
  assert.deepEqual(supplied.questions.map((question) => question.ref).filter((ref) => ref.includes("definition")), []);
  assert.equal(input(supplied, "g2/body:definition").required, true);
  assert.equal(input(supplied, "g2/body:definition").state, "supplied_by_step");
});

test("a set of records is tied to the later goal through the content its read hands over", async () => {
  const answers = {
    "g1/path_parameters:workspaceId": sourceItem["g1/path_parameters:workspaceId"],
    "g1/path_parameters:itemId": { from: "person", said: "every report", set: { where: { type: "report" } } },
    ...target("g2"),
    "g2/body:displayName": { from: "person", said: "under the same name", from_record: { set: "g1/path_parameters:itemId", member: "displayName" } },
    "g2/body:type": { from: "person", said: "every report", value: "report" },
  };
  const result = await plan(goal(["fabric/365", "fabric/344"], "copy every report in workspace ABC to workspace XYZ under the same name"), answers);
  assert.equal(result.runnable, true, JSON.stringify([result.questions, result.blocked]));
  assert.deepEqual(result.steps.filter((step) => step.role === "goal").map((step) => step.repeat), ["g1/path_parameters:itemId", "g1/path_parameters:itemId"]);
  assert.equal(input(result, "g2/body:definition").binding.step, "g1");
});

const archive = {
  "g1/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } },
  "g1/body:displayName": { from: "person", said: "a folder named Archive", value: "Archive" },
};
const archiveNeed = "create a folder named Archive in workspace ABC and move every report in that workspace into it";
const everyReportInto = { from: "person", said: "every report", set: { where: { type: "report" } } };
const intoQ1 = { from: "person", said: "into Q1", match: { displayName: "Q1" } };
const pipeline = {
  "g1/body:displayName": { from: "person", said: "a pipeline named Release", value: "Release" },
  "g2/body:workspaceId": { from: "person", said: "workspace ABC", match: { displayName: "ABC" } },
};
const pipelineNeed = "create a pipeline named Release and assign workspace ABC to its Test stage";

test("a goal that runs once before a set is accepted when it hands a value to the set's goals", async () => {
  const filling = await plan(goal(["fabric/6", "fabric/3"], archiveNeed), { ...archive, "g2/body:items": everyReportInto });
  assert.equal(filling.runnable, true);
  assert.deepEqual(filling.set.once, ["g1"]);
  assert.equal(filling.set.fills, true);
  assert.deepEqual(filling.proposed.map((entry) => [entry.ref, entry.step, entry.returns]), [["g2/body:targetFolderId", "g1", "response:id"]]);
  assert.deepEqual(input(filling, "g2/path_parameters:workspaceId").binding, { kind: "context", ref: "g1/path_parameters:workspaceId" });
  assert.deepEqual(filling.steps.filter((step) => step.role === "goal").map((step) => step.repeat), [undefined, "g2/body:items"]);
  const repeating = await plan(goal(["fabric/6", "fabric/7"], archiveNeed), { ...archive, "g2/path_parameters:itemId": everyReportInto });
  assert.equal(repeating.runnable, true);
  assert.deepEqual(repeating.set.once, ["g1"]);
  assert.equal(repeating.steps.find((step) => step.key === "g1").repeat, undefined);
  assert.equal(repeating.steps.find((step) => step.key === "g2").repeat, "g2/path_parameters:itemId");
  const asked = await plan(goal(["fabric/6", "fabric/7"], archiveNeed), { "g1/path_parameters:workspaceId": archive["g1/path_parameters:workspaceId"], "g2/path_parameters:itemId": everyReportInto });
  assert.equal(asked.questions.find((question) => question.ref === "g1/body:displayName").answer_forms.from_record, undefined);
  const perReport = await plan(goal(["fabric/6", "fabric/7"], archiveNeed), { ...archive, "g2/path_parameters:itemId": everyReportInto, "g1/body:displayName": { from: "person", said: "named like each report", from_record: { set: "g2/path_parameters:itemId", member: "displayName" } } });
  assert.deepEqual(perReport.steps.filter((step) => step.role === "goal").map((step) => step.repeat), ["g2/path_parameters:itemId", "g2/path_parameters:itemId"]);
});

test("independent once goals keep their position around scalar and bulk selections", async () => {
  const own = { "g2/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } } };
  for (const [operation, slot] of [["fabric/3", "g2/body:items"], ["fabric/7", "g2/path_parameters:itemId"]]) {
    const before = await plan(goal(["fabric/6", operation], archiveNeed), { ...archive, ...own, [slot]: everyReportInto, "g2/body:targetFolderId": intoQ1 });
    assert.equal(before.runnable, true);
    assert.deepEqual(before.set.once, ["g1"]);
  }
  const after = await plan(goal(["fabric/3", "fabric/6"], archiveNeed), {
    "g1/path_parameters:workspaceId": archive["g1/path_parameters:workspaceId"], "g1/body:items": everyReportInto, "g1/body:targetFolderId": intoQ1,
    "g2/path_parameters:workspaceId": archive["g1/path_parameters:workspaceId"], "g2/body:displayName": archive["g1/body:displayName"],
  });
  assert.equal(after.runnable, true);
  assert.deepEqual(after.set.once, ["g2"]);
});

test("a lookup that needs a value a goal that runs once returns is planned for the run, not blocked", async () => {
  const result = await plan(goal(["fabric/8", "fabric/10"], pipelineNeed), { ...pipeline, "g2/path_parameters:stageId": { from: "person", said: "its Test stage", match: { displayName: "Test" } } });
  assert.equal(result.runnable, true);
  assert.deepEqual(result.blocked, []);
  assert.equal(result.set, undefined);
  const lookup = result.steps.find((step) => step.key === "g2/path_parameters:stageId");
  assert.equal(lookup.role, "lookup");
  assert.deepEqual(lookup.after, ["g1"]);
  assert.equal(input(result, "g2/path_parameters:stageId").said, "its Test stage");
  assert.deepEqual(input(result, "g2/path_parameters:deploymentPipelineId").binding, { kind: "hand_over", step: "g1", returns: "response:id" });
  const everyWorkspace = await plan(goal(["fabric/8", "fabric/10"], pipelineNeed), { ...pipeline, "g2/body:workspaceId": { from: "person", said: "every workspace", set: "all" }, "g2/path_parameters:stageId": { from: "person", said: "its Test stage", match: { displayName: "Test" } } });
  assert.equal(everyWorkspace.runnable, true);
  assert.deepEqual(everyWorkspace.set.once, ["g1"]);
});

test("a selection lists which earlier goal supplies its inventory context", async () => {
  const everyStage = await plan(goal(["fabric/8", "fabric/10"], pipelineNeed), { ...pipeline, "g2/path_parameters:stageId": { from: "person", said: "every stage", set: "all" } });
  assert.equal(everyStage.runnable, true);
  assert.deepEqual(everyStage.set.after, ["g1"]);
});

test("a runnable plan whose set is written to says the confirmation will offer the choice to carry on", async () => {
  const { planView } = await import("../dist/src/planning/index.js");
  const written = planView(await plan(goal(["fabric/22"], "delete every workspace"), { "g1/path_parameters:workspaceId": { from: "person", said: "every workspace", set: "all" } }));
  assert.equal(written.runnable, true);
  assert.match(written.set.on_failure, /second digest that carries on past records the service refuses/u);
  const read = planView(await plan(goal(["fabric/2"], "what is in every workspace"), { "g1/path_parameters:workspaceId": { from: "person", said: "every workspace", set: "all" } }));
  assert.equal(read.set.on_failure, undefined);
});

test("the conditions of a list are carried once in the plan, and every question on that list refers to them", async () => {
  const result = await plan(goal(["fabric/3", "fabric/52"], "do something with items"));
  const onItems = result.questions.filter((question) => question.answer_forms.set?.conditions_in === "fabric/2");
  assert.ok(onItems.length >= 2, JSON.stringify(result.questions.map((question) => question.ref)));
  assert.deepEqual(Object.keys(result.lists), ["fabric/1", "fabric/2"]);
  assert.equal(result.questions.filter((question) => question.answer_forms.set?.conditions_in === "fabric/1").length, 2);
  assert.equal(result.lists["fabric/2"].list, "/v1/workspaces/{workspaceId}/items (fabric/2)");
  assert.ok(result.lists["fabric/2"].conditions.length > 5);
  assert.ok(onItems.every((question) => question.answer_forms.set.conditions === undefined));
  const { planView } = await import("../dist/src/planning/index.js");
  assert.deepEqual(Object.keys(planView(result).lists), ["fabric/1", "fabric/2"]);
});

test("an optional input with allowed values is listed with those values", async () => {
  const result = await plan(goal(["fabric/2"], "what is in workspace ABC"), { "g1/path_parameters:workspaceId": { from: "person", said: "workspace ABC", match: { displayName: "ABC" } } });
  assert.deepEqual(result.optional, [{ ref: "g1/query_parameters:type", kind: "fixed_values", values: ["DataPipeline", "Lakehouse", "Report", "SemanticModel", "GraphModel", "MLModel"] }]);
});

test("each value of any_of or none_of is recorded as applied after reading, without the list's filter", async () => {
  const said = "move every report and lakehouse";
  const result = await plan(goal(["fabric/3"], said), { "g1/body:items": { from: "person", said, set: { where: { type: { any_of: ["report", "lakehouse"] } } } } });
  const condition = result.inputs.find((entry) => entry.ref === "g1/body:items").binding.where[0];
  assert.deepEqual([condition.applied, condition.filter], ["after-reading", undefined]);
  assert.deepEqual(condition.alternatives.of.map((entry) => [entry.value, entry.applied, entry.filter]), [["Report", "after-reading", undefined], ["Lakehouse", "after-reading", undefined]]);
  const single = await plan(goal(["fabric/3"], "move every report"), { "g1/body:items": { from: "person", said: "move every report", set: { where: { type: "report" } } } });
  const one = single.inputs.find((entry) => entry.ref === "g1/body:items").binding.where[0];
  assert.deepEqual([one.applied, one.filter], ["filter", { input: "query_parameters:type" }]);
});

test("search ranks a word found in the operation's name above one in its summary or search terms, and that above one only in its path", async () => {
  const { createCatalogSearch } = await import("@spotultra/server-core");
  const entry = (id, operation, summary, path, terms = []) => ({ id, provider: "fabric", plane: "Fabric", reference_id: id, domain: "d", area: "a", action: "x", capability: "c", operation, method: "POST", path, host: "h", effect: "write", execution_identity: "delegated", contract_path: "", contract_sha256: "", fixed_query: {}, summary, search_terms: terms, documents: {} });
  const search = createCatalogSearch([
    entry("fabric/1", "Things_Get", "Reads a thing.", "/v1/items/move"),
    entry("fabric/2", "Folders_Rename", "Lets a person move items between folders.", "/v1/folders"),
    entry("fabric/3", "Folders_Tidy", "Tidies.", "/v1/folders/tidy", ["move items in bulk"]),
    entry("fabric/4", "Items_BulkMoveItems", "Moves several at once.", "/v1/bulk"),
    entry("fabric/5", "Items_Describe", "Describes how to move one.", "/v1/describe"),
  ]);
  const found = await search("move items");
  assert.deepEqual(found.items.map((item) => item.id), ["fabric/4", "fabric/5", "fabric/2", "fabric/3", "fabric/1"]);
  assert.equal(found.total, 5);
});

test("an allowed value the person's words do not state is never taken or chosen: the plan asks, with the question to put to the person, the values with their names, and the likely ones first as a suggestion", async () => {
  const said = "remove every one of those apps from workspace ABC";
  const answers = { "g1/path_parameters:workspaceId": { from: "person", said, match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said, set: { where: { "principal.type": "ServicePrincipal" } } } };
  const asked = await plan(goal(["fabric/77"], said), answers);
  assert.equal(asked.runnable, false);
  const question = asked.questions.find((entry) => entry.answer_forms.clarify !== undefined);
  assert.equal(question.kind, "condition");
  assert.deepEqual(question.answer_forms.values.slice().sort(), ["Group", "ServicePrincipal", "User"]);
  assert.deepEqual(question.answer_forms.meanings, { ServicePrincipal: ["App registration", "application"] });
  assert.deepEqual(question.answer_forms.clarify.likely, ["ServicePrincipal"]);
  assert.equal(question.answer_forms.values[0], "ServicePrincipal");
  assert.match(question.answer_forms.clarify.ask_the_person, /^For type, which do you mean: ServicePrincipal \(App registration or application\), or another of the 3 allowed values\?$/u);
  assert.match(question.answer_forms.clarify.says, /Do not choose one and do not answer this yourself: ask the person.*offer them to the person as a suggestion, never as a decision already made/u);
  assert.match(question.answer_forms.clarify.why, /does not stand in the person's words/u);
  assert.equal(asked.inputs.find((entry) => entry.ref === "g1/path_parameters:workspaceRoleAssignmentId").binding.where[0].value, undefined);
  const vague = await plan(goal(["fabric/77"], "remove every one of those from workspace ABC"), { ...answers, "g1/path_parameters:workspaceId": { from: "person", said: "from workspace ABC", match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said: "every one of those", set: { where: { "principal.type": "ServicePrincipal" } } } });
  const open = vague.questions.find((entry) => entry.answer_forms.clarify !== undefined).answer_forms.clarify;
  assert.deepEqual(open.likely, ["ServicePrincipal"]);
  assert.match(open.ask_the_person, /which do you mean: ServicePrincipal/u);
  const settled = await plan(goal(["fabric/77"], said), { ...answers, [question.ref]: { from: "person", said: "I mean the app registrations", value: "app registration" } });
  assert.deepEqual([settled.runnable, settled.inputs.find((entry) => entry.ref === "g1/path_parameters:workspaceRoleAssignmentId").binding.where[0].value, settled.inputs.find((entry) => entry.ref === "g1/path_parameters:workspaceRoleAssignmentId").binding.where[0].mapped_from], [true, "ServicePrincipal", "app registration"]);
  const plain = await plan(goal(["fabric/77"], "remove every group from workspace ABC"), { ...answers, "g1/path_parameters:workspaceId": { from: "person", said: "from workspace ABC", match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said: "every group", set: { where: { "principal.type": "group" } } } });
  assert.equal(plain.inputs.find((entry) => entry.ref === "g1/path_parameters:workspaceRoleAssignmentId").binding.where[0].mapped_from, undefined);
});

test("a condition maps the person's word through the names the corpus gives its allowed values, and offers those names", async () => {
  const said = "remove every app registration from workspace ABC";
  const answers = { "g1/path_parameters:workspaceId": { from: "person", said, match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said, set: { where: { "principal.type": "app registration" } } } };
  const result = await plan(goal(["fabric/77"], said), answers);
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  assert.equal(result.inputs.find((entry) => entry.ref === "g1/path_parameters:workspaceRoleAssignmentId").binding.where[0].value, "ServicePrincipal");
  const asked = await plan(goal(["fabric/77"], said));
  const offered = setOf(asked, "g1/path_parameters:workspaceRoleAssignmentId").conditions.find((condition) => condition.member === "principal.type");
  assert.deepEqual(offered.meanings, { ServicePrincipal: ["App registration", "application"] });
});
