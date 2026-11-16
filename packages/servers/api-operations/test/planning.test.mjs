import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { planningCorpus } from "./fixtures/chains.mjs";

const corpus = planningCorpus();

function plan(goal, answers) {
  return buildPlan(corpus, parsePlanRequest({ goal, ...(answers === undefined ? {} : { answers }) }));
}

function goal(operations, need = "move every report in workspace ABC into the Archive folder") {
  return { operations, need: { said: need } };
}

function input(result, ref) {
  return result.inputs.find((entry) => entry.ref === ref);
}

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

test("a plan selects at most one set, and a set fills only the goal operation it belongs to", async () => {
  await assert.rejects(plan(goal(["power-bi/10"], "every report of every workspace"), {
    "g1/path_parameters:groupId": { from: "person", said: "every workspace", set: "all" },
    "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
  }), { code: "plan_set_limit" });
  await assert.rejects(plan(goal(["fabric/3", "fabric/3"]), { ...moveAnswers }), { code: "plan_set_limit" });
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
  const values = items.answer_forms.set.conditions.filter((condition) => condition.compare === "value");
  assert.deepEqual(values, [
    { member: "displayName", compare: "value" }, { member: "configuredBy", compare: "value" }, { member: "connectionDetails.type", compare: "value" },
    { member: "tags[].displayName", compare: "value" }, { member: "users[].identifier", compare: "value" }, { member: "subscriptions[].title", compare: "value" }, { member: "subscriptions[].users[].identifier", compare: "value" },
    { member: "subscriptions[].users[].role", compare: "value" }, { member: "admins[]", compare: "value" },
  ]);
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
  const conditions = asked.questions.find((question) => question.ref === "g1/path_parameters:connectionId").answer_forms.set.conditions;
  assert.deepEqual(conditions.find((condition) => condition.member === lastUsed), { member: lastUsed, compare: "date", operators: ["before", "after", "absent"], or_absent: true });
  assert.deepEqual(conditions.find((condition) => condition.member === "usageCount"), { member: "usageCount", compare: "number", operators: ["below", "above", "absent"], or_absent: true });
  assert.deepEqual(conditions.find((condition) => condition.member === "displayName"), { member: "displayName", compare: "value" });
});
