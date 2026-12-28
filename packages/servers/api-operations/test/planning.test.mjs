import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { planningCorpus } from "./fixtures/chains/planning-corpus.mjs";
import { formOf, inputEntries, rowsOf, stepEntries } from "./support/plan-groups.mjs";
import { offeredNames } from "./support/field-tree.mjs";
import { refusalFacts, refusedAs } from "./support/refusals.mjs";

const corpus = planningCorpus();

function plan(goal, answers, view = {}) {
  return buildPlan(corpus, parsePlanRequest({ goal, ...(answers === undefined ? {} : { answers }), ...view }));
}

function setOf(result, ref) {
  const forms = (ref === undefined ? result.questions[0] : result.questions.find((question) => question.ref === ref)).answer_forms.set;
  const list = forms.conditions_in === undefined ? {} : result.lists[forms.conditions_in];
  const expanded = result.expanded?.[forms.conditions_in] ?? {};
  const conditions = list.conditions?.map((row) => expanded[row.member] ?? row);
  return { ...forms, ...list, ...(conditions === undefined ? {} : { conditions }) };
}

function goal(operations) {
  return { operations };
}

function input(result, ref) {
  return result.inputs.find((entry) => entry.ref === ref);
}

const several = ["any_of", "none_of", "absent", "present"];
const fragments = ["starts_with", "ends_with", "contains"];
const text = ["any_of", "none_of", ...fragments, "absent", "present"];

const moveAnswers = {
  "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } },
  "g1/body:items": { set: { where: { type: "report" } } },
  "g1/body:targetFolderId": { match: { displayName: "Archive" } },
};

test("a goal with nothing stated asks for each required input and is not runnable", async () => {
  const result = await plan(goal(["fabric/3"]));
  assert.equal(result.runnable, false);
  assert.deepEqual(result.questions.map((question) => question.ref).sort(), ["g1/body:items", "g1/path_parameters:workspaceId"]);
  assert.equal(input(result, "g1/body:targetFolderId").state, "left_out");
  assert.deepEqual(result.optional, [{ ref: "g1/body:targetFolderId", match: ["displayName"], id: "id" }]);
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
});

test("the plan digest is deterministic and changes with the answers", async () => {
  const first = await plan(goal(["fabric/3"]), moveAnswers);
  const second = await plan(goal(["fabric/3"]), structuredClone(moveAnswers));
  assert.equal(first.plan_sha256, "5b98271e6a0250d94966ce6b4813c922cde8e7c682e2f5aaeed77409e52130d1");
  assert.equal(first.plan_sha256, second.plan_sha256);
  const changed = await plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:targetFolderId": { match: { displayName: "Q1" } } });
  assert.equal(changed.plan_sha256, "2ea39b038e0e30bc7cfe0811d592b35c02e7329bc25ec6b920d04d552783cd5e");
  assert.notEqual(changed.plan_sha256, first.plan_sha256);
});

test("an answer is taken as given, and one that names a member the record cannot be matched by is refused", async () => {
  const option = await plan(goal(["fabric/40"]), { "g1/body:kind": { value: "full" } });
  assert.equal(input(option, "g1/body:kind").state, "stated");
  assert.equal((await plan(goal(["fabric/3"]), { ...moveAnswers, "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } })).runnable, true);
  await assert.rejects(plan(goal(["fabric/3"]), { "g1/path_parameters:workspaceId": { match: { name: "ABC" } } }), refusedAs("g1/path_parameters:workspaceId", "match may name only the names under members"));
});

test("a match value is one value, and each is refused on an input that takes one record", async () => {
  const workspace = "g1/path_parameters:workspaceId";
  for (const value of [["ABC", "XYZ"], { contains: "ABC" }]) {
    await assert.rejects(plan(goal(["fabric/3"]), { ...moveAnswers, [workspace]: { match: { displayName: value } } }), (error) => error.code === "answers_refused" && /each member under match takes one value/u.test(error.message), JSON.stringify(value));
  }
  await assert.rejects(plan(goal(["fabric/3"]), { ...moveAnswers, [workspace]: { each: [{ match: { displayName: "ABC" } }] } }), (error) => error.code === "answers_refused" && /only an input that takes many identities accepts each/u.test(error.message));
});

test("null or empty text is refused as a match value and as a condition value, also inside any_of and for a value outside the catalog", async () => {
  const workspace = "g1/path_parameters:workspaceId";
  for (const value of [null, "", "  "]) {
    await assert.rejects(plan(goal(["fabric/3"]), { ...moveAnswers, [workspace]: { match: { displayName: value } } }), (error) => error.code === "answers_refused" && /each member under match takes one value/u.test(error.message), JSON.stringify(value));
  }
  const blank = (error) => error.code === "answers_refused" && /names nothing when it is null or empty text/u.test(error.message);
  const connections = (where) => plan(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { set: { where } } });
  for (const where of [{ displayName: "" }, { displayName: null }, { displayName: { any_of: ["Lake", ""] } }]) await assert.rejects(connections(where), blank, JSON.stringify(where));
  const assignments = (where) => plan(goal(["fabric/77"]), { [workspace]: { match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": { set: { where } } });
  await assert.rejects(assignments({ "principal.servicePrincipalDetails.aadAppId": " " }), blank);
  assert.equal((await connections({ displayName: "Lake" })).runnable, true);
});

test("an empty ID, token, ref, file or path is refused, and so is an empty value for an input that takes an exact value", async () => {
  const refused = (pattern) => (error) => error.code === "answers_refused" && pattern.test(error.message);
  for (const answer of [{ id: " " }, { token: " " }, { same_as: " " }, { file: " " }, { set: { folder: " " } }, { set: { files: ["a.csv", " "] } }]) {
    await assert.rejects(async () => plan(goal(["fabric/3"]), { ...moveAnswers, "g1/path_parameters:workspaceId": answer }), refused(/the answer's text is empty/u), JSON.stringify(answer));
  }
  for (const value of ["", " "]) {
    await assert.rejects(plan(goal(["fabric/40"]), { "g1/choice:body:target": { branch: "a" }, "g1/body:principal.id": { value } }), refused(/takes an existing or exact value, and null or empty text names nothing/u), JSON.stringify(value));
  }
});

test("a value that fits no allowed value suggests the ones sharing a word with it, split at separators and at capitals", async () => {
  const asked = await plan(goal(["fabric/77"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": { set: { where: { "principal.type": "service-thing" } } } });
  const clarify = asked.questions.find((entry) => entry.answer_forms.clarify !== undefined).answer_forms.clarify;
  assert.deepEqual(clarify.likely, ["ServicePrincipal"]);
});

test("an answer for a ref the plan never returned is refused, and an unknown goal operation is named", async () => {
  await assert.rejects(plan(goal(["fabric/3"]), { "g9/path_parameters:x": { value: "x" } }), refusedAs("g9/path_parameters:x", "no input in this plan has this ref"));
  await assert.rejects(plan(goal(["fabric/999"])), { code: "goal_operation_unknown" });
});

test("value sources that are unavailable refuse planning with their reason", async () => {
  await assert.rejects(buildPlan(planningCorpus({ status: "unavailable" }), parsePlanRequest({ goal: goal(["fabric/3"]) })), { code: "value_sources_unavailable", message: "no rules" });
});

test("one record may be named by any member its source lists, a nested one by its dotted name, and by no other", async () => {
  const asked = await plan(goal(["fabric/71"]));
  const forms = asked.questions.find((question) => question.ref === "g1/path_parameters:connectionId").answer_forms;
  assert.deepEqual(forms.match, ["displayName", "connectionDetails.path", "connectionDetails.type"]);
  const byType = { "g1/path_parameters:connectionId": { match: { "connectionDetails.type": "MySql" } } };
  const result = await plan(goal(["fabric/71"]), byType);
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/path_parameters:connectionId").binding, { kind: "select", step: "g1/path_parameters:connectionId", match: { "response:value[].connectionDetails.type": "MySql" } });
  const both = await plan(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { match: { "connectionDetails.type": "MySql", displayName: "CTU TPCDS" } } });
  assert.deepEqual(input(both, "g1/path_parameters:connectionId").binding.match, { "response:value[].connectionDetails.type": "MySql", "response:value[].displayName": "CTU TPCDS" });
  await assert.rejects(plan(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { match: { connectivityType: "PersonalCloud" } } }), (error) => {
    assert.equal(error.code, "answers_refused");
    assert.deepEqual(offeredNames(error), ["displayName", "usageCount", "connectionDetails.path", "connectionDetails.type", "connectionRecency.lastCredentialUsedDateTime"]);
    return true;
  });
});

test("a member with allowed values that the source offers to narrow by is accepted in a match answer", async () => {
  const asked = await plan(goal(["fabric/24"]), { "g1/path_parameters:workspaceId": moveAnswers["g1/path_parameters:workspaceId"] });
  const forms = asked.questions.find((question) => question.ref === "g1/path_parameters:itemId").answer_forms;
  assert.deepEqual(forms.narrow_by.map((entry) => entry.member), ["type"]);
  const result = await plan(goal(["fabric/24"]), {
    "g1/path_parameters:workspaceId": moveAnswers["g1/path_parameters:workspaceId"],
    "g1/path_parameters:itemId": { match: { displayName: "Sales", type: "report" } },
  });
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/path_parameters:itemId").binding.match, { "response:value[].displayName": "Sales", "response:value[].type": "report" });
});

test("a value taken from each record of a set may be any member the record can be named by", async () => {
  const everyBlob = { "g1/path_parameters:connectionId": { set: { where: { "connectionDetails.type": "AzureBlobs" } } } };
  const asked = await plan(goal(["fabric/74"]), everyBlob);
  assert.deepEqual(asked.questions.find((question) => question.ref === "g1/body:note").answer_forms.from_record, { set: "g1/path_parameters:connectionId", members: ["displayName", "connectionDetails.path", "connectionDetails.type", "connectivityType"] });
  const result = await plan(goal(["fabric/74"]), { ...everyBlob, "g1/body:note": { from_record: { set: "g1/path_parameters:connectionId", member: "connectionDetails.path" } } });
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/body:note").binding, { kind: "from_record", set: "g1/path_parameters:connectionId", member: "response:value[].connectionDetails.path" });
});

test("a fixed value the person names maps to the allowed value, and an unmappable word becomes a question", async () => {
  const mapped = await plan(goal(["fabric/2"]), {
    "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } },
    "g1/query_parameters:type": { value: "data pipeline" },
  });
  assert.deepEqual(input(mapped, "g1/query_parameters:type").binding, { kind: "value", value: "DataPipeline" });
  const ambiguous = await plan(goal(["fabric/2"]), {
    "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } },
    "g1/query_parameters:type": { value: "model" },
  });
  assert.equal(ambiguous.runnable, false);
  assert.equal(ambiguous.questions[0].ref, "g1/query_parameters:type");
  assert.ok(ambiguous.questions[0].answer_forms.values.includes("SemanticModel"));
});

test("a plan offers a deprecated value apart from the current ones and still accepts it when the person names it", async () => {
  const retired = { value: "Dataflow", reason: "Microsoft is retiring this item type.", replacement: "DataPipeline" };
  const withRetired = planningCorpus({ deprecated: { 8: [retired] } });
  const planned = (answers) => buildPlan(withRetired, parsePlanRequest({ goal: goal(["fabric/2"]), answers: { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, ...answers } }));
  const optional = (await planned({})).optional.find((entry) => entry.ref === "g1/query_parameters:type");
  assert.deepEqual(optional.values, ["DataPipeline", "Lakehouse", "Report", "SemanticModel", "GraphModel", "MLModel"]);
  assert.deepEqual(optional.deprecated_values, [retired]);
  const asked = (await planned({ "g1/query_parameters:type": { value: "model" } })).questions.find((question) => question.ref === "g1/query_parameters:type");
  assert.equal(asked.answer_forms.values.includes("Dataflow"), false);
  assert.deepEqual(asked.answer_forms.deprecated_values, [retired]);
  assert.deepEqual(input(await planned({ "g1/query_parameters:type": { value: "Dataflow" } }), "g1/query_parameters:type").binding, { kind: "value", value: "Dataflow" });
  const listed = await buildPlan(withRetired, parsePlanRequest({ goal: goal(["fabric/3", "fabric/52"]) }));
  const type = listed.lists["fabric/2"].conditions.find((condition) => condition.member === "type");
  assert.deepEqual(type.values, ["DataPipeline", "Lakehouse", "Report", "SemanticModel", "GraphModel", "MLModel"]);
  assert.deepEqual(type.deprecated_values, [retired]);
});

test("a plan marks a deprecated request input with the contract's reason, in its inputs and its optional inputs", async () => {
  const ignored = { reason: "Microsoft ignores this field.", replacements: [{ plane: "Fabric", spotultra_id: "52" }] };
  const marking = planningCorpus({ deprecatedInputs: { "fabric/2": { "query_parameters:type": ignored, "path_parameters:workspaceId": ignored } } });
  const result = await buildPlan(marking, parsePlanRequest({ goal: goal(["fabric/2"]), answers: { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } } }));
  assert.deepEqual(result.optional.find((entry) => entry.ref === "g1/query_parameters:type").deprecated, ignored);
  assert.deepEqual(input(result, "g1/path_parameters:workspaceId").deprecated, ignored);
  const { planView } = await import("../dist/src/planning/index.js");
  const shown = inputEntries(result).find((entry) => entry.ref === "g1/path_parameters:workspaceId");
  assert.deepEqual(shown.deprecated, ignored);
  assert.deepEqual(formOf(planView(result), "g1/query_parameters:type").deprecated, ignored);
  const plain = await plan(goal(["fabric/2"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } });
  assert.equal(Object.hasOwn(input(plain, "g1/path_parameters:workspaceId"), "deprecated"), false);
});

test("choices, single allowed values, external gaps and other gaps each get their own state", async () => {
  const open = await plan(goal(["fabric/40"]));
  assert.equal(input(open, "g1/body:role").state, "fixed");
  assert.deepEqual(input(open, "g1/body:role").binding, { kind: "value", value: "Owner" });
  assert.ok(open.questions.some((question) => question.ref === "g1/choice:body:target" && question.kind === "choice"));
  assert.equal(input(open, "g1/body:target.a.path").state, "awaiting_choice");
  const principal = open.questions.find((question) => question.ref === "g1/body:principal.id");
  assert.equal(principal.answer_forms.gap, "external:microsoft-entra");
  assert.equal(input(open, "g1/body:note").state, "left_out");
  const chosen = await plan(goal(["fabric/40"]), {
    "g1/choice:body:target": { branch: "a" },
    "g1/body:principal.id": { value: "0000-1111" },
  });
  assert.equal(input(chosen, "g1/body:target.a.path").required, true);
  assert.equal(input(chosen, "g1/body:target.a.path").state, "unresolved");
  assert.equal(input(chosen, "g1/body:target.b.location").state, "not_chosen");
  assert.equal(chosen.questions[0].answer_forms.existing, "onelake-path");
  const blocked = await plan(goal(["fabric/41"]));
  assert.equal(blocked.runnable, false);
  assert.match(blocked.blocked[0].detail, /allowed-values-not-in-contract/u);
});

test("several goal operations repeat per record only when each is tied to the set", async () => {
  const base = {
    "g1/path_parameters:groupId": { match: { name: "ABC" } },
    "g1/path_parameters:reportId": { set: "all" },
    "g1/body:targetWorkspaceId": { match: { name: "XYZ" } },
  };
  const untied = await plan(goal(["power-bi/10", "power-bi/12"]), base);
  assert.equal(untied.runnable, false);
  const reportQuestion = untied.questions.find((question) => question.ref === "g2/path_parameters:reportId");
  assert.equal(reportQuestion.answer_forms.same_as[0], "g1/path_parameters:reportId");
  const name = untied.questions.find((question) => question.ref === "g1/body:name");
  assert.deepEqual(name.answer_forms.from_record, { set: "g1/path_parameters:reportId", members: ["name"] });
  const tied = await plan(goal(["power-bi/10", "power-bi/12"]), {
    ...base,
    "g1/body:name": { from_record: { set: "g1/path_parameters:reportId", member: "name" } },
    "g2/path_parameters:groupId": { same_as: "g1/path_parameters:groupId" },
    "g2/path_parameters:reportId": { same_as: "g1/path_parameters:reportId" },
  });
  assert.equal(tied.runnable, true);
  assert.deepEqual(tied.set, { ref: "g1/path_parameters:reportId", step: "g1", fills: false });
  assert.equal(tied.steps.find((step) => step.key === "g2").repeat, "g1/path_parameters:reportId");
  assert.deepEqual(input(tied, "g1/body:name").binding, { kind: "from_record", set: "g1/path_parameters:reportId", member: "response:value[].name" });
  await assert.rejects(plan(goal(["power-bi/10"]), { ...base, "g1/body:name": { from_record: { set: "g1/path_parameters:reportId", member: "id" } } }), refusedAs("g1/body:name", "from_record must name the set this step repeats over and one of the"));
});

const everyReport = {
  "g1/path_parameters:groupId": { set: "all" },
  "g1/path_parameters:reportId": { set: "all" },
};

test("a set whose list is read for each record of another set is planned inside it, whichever answer comes first", async () => {
  const nested = await plan(goal(["power-bi/10"]), { ...everyReport, "g1/body:name": { from_record: { set: "g1/path_parameters:groupId", member: "name" } } });
  assert.equal(nested.runnable, true);
  assert.deepEqual(nested.set, { ref: "g1/path_parameters:reportId", step: "g1", fills: false, outer: "g1/path_parameters:groupId" });
  assert.deepEqual(input(nested, "g1/path_parameters:reportId/path_parameters:groupId").binding, { kind: "context", ref: "g1/path_parameters:groupId" });
  assert.deepEqual(input(nested, "g1/body:name").binding, { kind: "from_record", set: "g1/path_parameters:groupId", member: "response:value[].name" });
  const order = nested.steps.map((step) => step.key);
  assert.ok(order.indexOf("g1/path_parameters:groupId") < order.indexOf("g1/path_parameters:reportId"));
  assert.equal(nested.steps.find((step) => step.key === "g1").repeat, "g1/path_parameters:reportId");
  const reversed = await plan(goal(["power-bi/12"]), Object.fromEntries(Object.entries(everyReport).reverse()));
  assert.deepEqual(reversed.set, { ref: "g1/path_parameters:reportId", step: "g1", fills: false, outer: "g1/path_parameters:groupId" });
  const asked = await plan(goal(["power-bi/10"]), everyReport);
  assert.deepEqual(asked.questions.find((question) => question.ref === "g1/body:name").answer_forms.from_record, { set: "g1/path_parameters:reportId", members: ["name"], outer: { set: "g1/path_parameters:groupId", members: ["name"] } });
});

test("separate goals can select their own records while a nested selection keeps its input and condition rules", async () => {
  const named = { match: { name: "ABC" } };
  const separate = await plan(goal(["power-bi/12", "power-bi/12"]), {
    "g1/path_parameters:groupId": named, "g1/path_parameters:reportId": { set: "all" },
    "g2/path_parameters:groupId": named, "g2/path_parameters:reportId": { set: "all" },
  });
  assert.deepEqual(separate.sets.map((set) => set.ref), ["g1/path_parameters:reportId", "g2/path_parameters:reportId"]);
  const clone = goal(["power-bi/10"]);
  const inputs = {
    "g1/path_parameters:groupId": named,
    "g1/path_parameters:reportId": { set: "all" },
    "g1/body:targetWorkspaceId": { set: "all" },
    "g1/body:name": { value: "copy" },
  };
  const ambiguous = await plan(clone, inputs);
  assert.equal(ambiguous.runnable, false);
  const question = ambiguous.questions.find((entry) => entry.answer_forms.value?.pairs);
  assert.ok(question);
  const pairs = [{ parent: "Sales", child: "West" }, { parent: "Costs", child: "East" }];
  const clarified = await plan(clone, { ...inputs, [question.ref]: { value: pairs } });
  assert.equal(clarified.runnable, true);
  assert.deepEqual(clarified.set.relations[0].pairs, pairs);
  const nested = await plan(goal(["fabric/3"]), {
    "g1/path_parameters:workspaceId": { set: "all" },
    "g1/body:items": { set: { where: { type: "report" } } },
  });
  assert.equal(nested.runnable, true);
  assert.equal(nested.set.outer, "g1/path_parameters:workspaceId");
  assert.equal(nested.set.fills, true);
  assert.equal((await plan(goal(["fabric/77"]), {
    "g1/path_parameters:workspaceId": { set: "all" },
    "g1/path_parameters:workspaceRoleAssignmentId": { set: { where: { "grant.origin.folderId": { match: { displayName: "Archive" } } } } },
  })).runnable, true);
  const unfinished = await plan(goal(["fabric/3", "fabric/3"]), { ...moveAnswers });
  assert.ok(unfinished.questions.some((question) => question.ref.startsWith("g2/")));
});

const kelly = { set: { where: { "principal.userDetails.userPrincipalName": "kelly@example.com" } } };

test("a set question offers members three and more levels deep by their short member", async () => {
  const result = await plan(goal(["fabric/77"]));
  const offered = setOf(result, "g1/path_parameters:workspaceRoleAssignmentId").conditions;
  assert.deepEqual(offered.filter((condition) => condition.member.split(".").length > 2), [
    { member: "principal.userDetails.userPrincipalName", compare: "value", operators: text },
    { member: "principal.groupDetails.groupType", compare: "value", operators: text },
    { member: "principal.servicePrincipalDetails.aadAppId", compare: "identity", operators: several },
    { member: "grant.origin.channel.review.state", compare: "fixed_values", operators: several, values: ["Direct", "Inherited"] },
    { member: "grant.origin.folderId", compare: "identity", operators: several },
  ]);
});

test("a condition on a deep member is bound as stated for one named workspace and for every workspace", async () => {
  const one = await plan(goal(["fabric/77"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": kelly });
  assert.equal(one.runnable, true);
  assert.deepEqual(one.set, { ref: "g1/path_parameters:workspaceRoleAssignmentId", step: "g1", fills: false });
  assert.deepEqual(input(one, "g1/path_parameters:workspaceRoleAssignmentId").binding.where, [{ member: "response:value[].principal.userDetails.userPrincipalName", compare: "value", applied: "after-reading", ref: "g1/path_parameters:workspaceRoleAssignmentId/where:principal.userDetails.userPrincipalName", value: "kelly@example.com" }]);
  const every = await plan(goal(["fabric/77"]), { "g1/path_parameters:workspaceId": { set: "all" }, "g1/path_parameters:workspaceRoleAssignmentId": kelly });
  assert.equal(every.runnable, true);
  assert.deepEqual(every.set, { ref: "g1/path_parameters:workspaceRoleAssignmentId", step: "g1", fills: false, outer: "g1/path_parameters:workspaceId" });
  const deep = await plan(goal(["fabric/77"]), {
    "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } },
    "g1/path_parameters:workspaceRoleAssignmentId": { set: { where: { "grant.origin.channel.review.state": "inherited", "principal.servicePrincipalDetails.aadAppId": "00000000-0000-0000-0000-00000000aaaa" } } },
  });
  assert.deepEqual(input(deep, "g1/path_parameters:workspaceRoleAssignmentId").binding.where.map((condition) => [condition.member, condition.value]), [["response:value[].grant.origin.channel.review.state", "Inherited"], ["response:value[].principal.servicePrincipalDetails.aadAppId", "00000000-0000-0000-0000-00000000aaaa"]]);
});

test("a value an earlier goal operation returns is handed over, with its state where the corpus states one", async () => {
  const created = await plan(goal(["fabric/20", "fabric/21"]), { "g1/body:displayName": { value: "Lab" } });
  assert.deepEqual(input(created, "g2/path_parameters:workspaceId").binding, { kind: "hand_over", step: "g1", returns: "response:id" });
  assert.equal(created.runnable, true);
  assert.deepEqual(created.proposed, [{ ref: "g2/path_parameters:workspaceId", step: "g1" }]);
  const overridden = await plan(goal(["fabric/20", "fabric/21"]), {
    "g1/body:displayName": { value: "Lab" },
    "g2/path_parameters:workspaceId": { match: { displayName: "ABC" } },
  });
  assert.equal(input(overridden, "g2/path_parameters:workspaceId").binding.kind, "select");
  assert.deepEqual(overridden.proposed, []);
  const scan = await plan(goal(["power-bi/30", "power-bi/31"]), { "g1/body:label": { value: "nightly" } });
  const handle = input(scan, "g2/path_parameters:scanId");
  assert.equal(handle.state, "supplied_by_step");
  assert.equal(handle.binding.state.operation, "power-bi/31");
});

test("an ID several earlier steps return is a question that names them, and the step answered hands it over", async () => {
  const workspace = { match: { displayName: "ABC" } };
  const answers = { "g1/path_parameters:workspaceId": workspace, "g1/body:displayName": { value: "One" }, "g2/path_parameters:workspaceId": workspace, "g2/body:displayName": { value: "Two" }, "g3/path_parameters:workspaceId": workspace };
  const asked = await plan(goal(["fabric/23", "fabric/23", "fabric/24"]), answers);
  const item = "g3/path_parameters:itemId";
  assert.deepEqual([asked.blocked, asked.questions.map((question) => question.ref)], [[], [item]]);
  const [question] = asked.questions;
  assert.deepEqual(question.answer_forms.returned, [{ step: "g1", member: "id" }, { step: "g2", member: "id" }]);
  assert.deepEqual(question.answer_forms.match, ["displayName"]);
  assert.match(question.note, /g1, g2/u);
  const settled = await plan(goal(["fabric/23", "fabric/23", "fabric/24"]), { ...answers, [item]: { returned: { step: "g2", member: "id" } } });
  assert.equal(settled.runnable, true);
  assert.deepEqual(input(settled, item).binding, { kind: "hand_over", step: "g2", returns: "response:id" });
});

test("a handle several earlier steps return is a question that names them, and the step answered hands it over as a single one does", async () => {
  const operations = ["power-bi/32", "power-bi/34", "power-bi/32", "power-bi/34"];
  const answers = Object.fromEntries(["g2", "g4"].flatMap((step) => [[`${step}/path_parameters:groupId`, { match: { name: "ABC" } }], [`${step}/path_parameters:reportId`, { match: { name: "Sales" } }]]));
  const handle = "g4/path_parameters:exportId";
  const asked = await plan(goal(operations), answers);
  assert.deepEqual(asked.blocked, []);
  assert.equal(input(asked, "g2/path_parameters:exportId").binding.step, "g1");
  assert.deepEqual(asked.questions.find((question) => question.ref === handle).answer_forms, { returned: [{ step: "g1", member: "id" }, { step: "g3", member: "id" }] });
  const settled = await plan(goal(operations), { ...answers, [handle]: { returned: { step: "g3", member: "id" } } });
  assert.equal(settled.runnable, true);
  const { state, step } = input(settled, handle).binding;
  assert.deepEqual([step, state.operation], ["g3", "power-bi/33"]);
});

test("a plan shows the note of each goal operation and never that of a lookup", async () => {
  const base = planningCorpus();
  const noted = { ...base, operation: (id) => ({ ...base.operation(id), note: `Know this of ${id}.` }) };
  const answers = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };
  const result = await buildPlan(noted, parsePlanRequest({ goal: goal(["fabric/2"]), answers }));
  assert.ok(result.steps.length > 1);
  assert.deepEqual(result.notes, { g1: "Know this of fabric/2." });
  const { planView } = await import("../dist/src/planning/index.js");
  assert.deepEqual(planView(result).notes, { g1: "Know this of fabric/2." });
  assert.equal(Object.hasOwn(planView(await plan(goal(["fabric/2"]), answers)), "notes"), false);
});

test("a handle's producer is called on the resources its consumer names, so the person is asked once", async () => {
  const open = await plan(goal(["power-bi/32", "power-bi/34"]));
  assert.deepEqual(open.questions.map((question) => question.ref).sort(), ["g2/path_parameters:groupId", "g2/path_parameters:reportId"]);
  assert.deepEqual(input(open, "g1/path_parameters:groupId").binding, { kind: "context", ref: "g2/path_parameters:groupId" });
  assert.deepEqual(input(open, "g1/body:format").binding, { kind: "value", value: "PDF" });
  const stated = await plan(goal(["power-bi/32", "power-bi/34"]), {
    "g2/path_parameters:groupId": { match: { name: "ABC" } },
    "g2/path_parameters:reportId": { match: { name: "Sales" } },
  });
  assert.equal(stated.runnable, true);
  const order = stated.steps.map((step) => step.key);
  assert.ok(order.indexOf("g2/path_parameters:reportId") < order.indexOf("g1"));
  assert.equal(input(stated, "g2/path_parameters:exportId").binding.state.operation, "power-bi/33");
});

test("a lookup or set list takes no optional input from an answer, so nothing can narrow what is read", async () => {
  await assert.rejects(plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:items/query_parameters:type": { value: "Report" } }), refusedAs("g1/body:items/query_parameters:type", "no input in this plan has this ref"));
  await assert.rejects(plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:items/query_parameters:type": { value: "Report" } }), refusedAs("g1/body:items/query_parameters:type", "no input in this plan has this ref"));
});

test("same_as joins only inputs read from the same list, and only those are offered", async () => {
  const base = {
    "g1/path_parameters:groupId": { match: { name: "ABC" } },
    "g1/path_parameters:reportId": { set: "all" },
  };
  await assert.rejects(plan(goal(["power-bi/10"]), { ...base, "g1/body:targetWorkspaceId": { same_as: "g1/path_parameters:reportId" } }), refusedAs("g1/body:targetWorkspaceId", "same_as must name another identity input of this plan that is read"));
  const untied = await plan(goal(["power-bi/10", "power-bi/12"]), base);
  assert.deepEqual(untied.questions.find((question) => question.ref === "g2/path_parameters:reportId").answer_forms.same_as, ["g1/path_parameters:reportId"]);
  assert.deepEqual(untied.questions.find((question) => question.ref === "g2/path_parameters:groupId").answer_forms.same_as, ["g1/path_parameters:groupId"]);
});

test("an identity condition given as an id is compared with the record as stated, and one given by name resolves through its list, each shown in the binding", async () => {
  const result = await plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:items": { set: { where: { folderId: "f-1" } } } });
  assert.equal(result.steps.find((entry) => entry.key === "g1/body:items/where:folderId"), undefined);
  assert.deepEqual(input(result, "g1/body:items").binding.where, [{ member: "response:value[].folderId", compare: "identity", applied: "after-reading", ref: "g1/body:items/where:folderId", value: "f-1" }]);
  const named = await plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:items": { set: { where: { folderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(named.steps.find((entry) => entry.key === "g1/body:items/where:folderId").operation, "fabric/4");
  assert.deepEqual(input(named, "g1/body:items").binding.where[0].match, { displayName: "Q1" });
});

test("a derived discriminator is set by the plan from the branch the members choose", async () => {
  const chosen = await plan(goal(["fabric/42"]), {
    "g1/body:ref.itemId": { value: "1" },
    "g1/body:ref.workspaceId": { value: "2" },
  });
  assert.equal(chosen.runnable, true);
  assert.deepEqual(input(chosen, "g1/body:ref.referenceType"), { ref: "g1/body:ref.referenceType", step: "g1", member: "body:ref.referenceType", kind: "fixed_values", required: false, state: "fixed", binding: { kind: "value", value: "ById" } });
  const absent = await plan(goal(["fabric/42"]));
  assert.equal(input(absent, "g1/body:ref.referenceType").state, "left_out");
});

test("an input whose list lives in My workspace when left empty blocks the plan instead of asking", async () => {
  const empty = await plan(goal(["fabric/43"]), { "g1/body:targetDashboardId": { match: { displayName: "Main" } } });
  assert.equal(empty.runnable, false);
  assert.equal(empty.questions.length, 0);
  assert.match(empty.blocked[0].detail, /g1\/body:targetGroupId.*My workspace/u);
  assert.equal(input(empty, "g1/body:targetGroupId").state, "left_out");
  const named = await plan(goal(["fabric/43"]), {
    "g1/body:targetDashboardId": { match: { displayName: "Main" } },
    "g1/body:targetGroupId": { match: { name: "ABC" } },
  });
  assert.equal(named.runnable, true);
});

test("plan questions carry no value-directory guidance", async () => {
  const result = await plan(goal(["fabric/3"]));
  assert.ok(result.questions.every((question) => !Object.hasOwn(question, "guidance")));
});

test("a hand-over binds the consumer's other inputs to the producer, and an entry with unbound inputs is not used", async () => {
  const create = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g1/body:displayName": { value: "Lab" } };
  const bound = await plan(goal(["fabric/23", "fabric/24"]), create);
  assert.equal(bound.runnable, true);
  assert.deepEqual(input(bound, "g2/path_parameters:itemId").binding, { kind: "hand_over", step: "g1", returns: "response:id" });
  assert.deepEqual(input(bound, "g2/path_parameters:workspaceId").binding, { kind: "context", ref: "g1/path_parameters:workspaceId" });
  const unbound = await plan(goal(["fabric/23", "fabric/25"]), create);
  assert.equal(input(unbound, "g2/path_parameters:itemId").state, "unresolved");
  assert.ok(unbound.questions.some((question) => question.ref === "g2/path_parameters:itemId"));
});

test("a producer whose result is fetched by another operation names that follow-up instead of fetching it", async () => {
  const answers = { "g1/path_parameters:groupId": { match: { name: "ABC" } }, "g1/path_parameters:reportId": { match: { name: "Sales" } } };
  const alone = await plan(goal(["power-bi/32"]), answers);
  assert.equal(alone.follow_ups.length, 1);
  assert.deepEqual({ ...alone.follow_ups[0], result_context: undefined }, { step: "g1", result_operation: "power-bi/34", result_context: undefined });
  const both = await plan(goal(["power-bi/32", "power-bi/34"]), { "g2/path_parameters:groupId": answers["g1/path_parameters:groupId"], "g2/path_parameters:reportId": answers["g1/path_parameters:reportId"] });
  assert.deepEqual(both.follow_ups, []);
});

test("a plan whose goal or lookup would go through a retired operation is refused with the retirement message", async () => {
  const base = planningCorpus();
  const retiredMessage = "fabric/1 (Workspaces_List) was retired by Microsoft. Use fabric/46 (Stages_List) instead.";
  const retiring = { ...base, operation: (id) => id === "fabric/1" ? { ...base.operation(id), retired: retiredMessage } : base.operation(id) };
  const answers = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };
  await assert.rejects(buildPlan(retiring, parsePlanRequest({ goal: goal(["fabric/2"]), answers })), { code: "operation_retired", message: retiredMessage });
  await assert.rejects(buildPlan(retiring, parsePlanRequest({ goal: goal(["fabric/1"]) })), { code: "operation_retired", message: retiredMessage });
  const live = await buildPlan(base, parsePlanRequest({ goal: goal(["fabric/2"]), answers }));
  assert.ok(live.steps.some((step) => step.operation === "fabric/1"));
});

test("a plan never chooses a deprecated operation to look a value up, but plans one named as the goal", async () => {
  const base = planningCorpus();
  const notice = "fabric/1 (Workspaces_List) is deprecated by Microsoft and retires on 2027-01-01. Use fabric/46 (Stages_List) instead.";
  const deprecating = { ...base, operation: (id) => id === "fabric/1" ? { ...base.operation(id), deprecated: notice } : base.operation(id) };
  const answers = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };
  const looked = await buildPlan(deprecating, parsePlanRequest({ goal: goal(["fabric/2"]), answers }));
  assert.equal(looked.steps.some((step) => step.operation === "fabric/1"), false);
  assert.equal(looked.runnable, false);
  assert.ok(JSON.stringify(looked).includes(notice));
  const named = await buildPlan(deprecating, parsePlanRequest({ goal: goal(["fabric/1"]) }));
  assert.ok(named.steps.some((step) => step.operation === "fabric/1"));
});

test("a set question offers top-level and nested text value conditions by their short member", async () => {
  const result = await plan(goal(["fabric/3"]));
  const items = result.questions.find((question) => question.ref === "g1/body:items");
  assert.equal(items.answer_forms.set.conditions_in, "fabric/2");
  assert.equal(items.answer_forms.set.conditions, undefined);
  const values = setOf(result, "g1/body:items").conditions.filter((condition) => condition.compare === "value");
  assert.deepEqual(values, ["displayName", "configuredBy", "connectionDetails.type", "tags[].displayName", "users[].identifier", "subscriptions[].title", "subscriptions[].users[].identifier", "subscriptions[].users[].role", "admins[]"]
    .map((member) => ({ member, compare: "value", operators: text })));
});

test("a nested value condition is kept as stated, compared after reading, never bound as a filter", async () => {
  const answers = { ...moveAnswers, "g1/body:items": { set: { where: { "connectionDetails.type": "SQL" } } } };
  const result = await plan(goal(["fabric/3"]), answers);
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/body:items").binding.where, [{ member: "response:value[].connectionDetails.type", compare: "value", applied: "after-reading", ref: "g1/body:items/where:connectionDetails.type", value: "SQL" }]);
  assert.equal(input(result, "g1/body:items/query_parameters:type"), undefined);
});

test("a condition inside an array is offered and bound by its short member with the array marker, and must be stated", async () => {
  const answers = { ...moveAnswers, "g1/body:items": { set: { where: { "tags[].displayName": "Finance" } } } };
  const result = await plan(goal(["fabric/3"]), answers);
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g1/body:items").binding.where, [{ member: "response:value[].tags[].displayName", compare: "value", applied: "after-reading", ref: "g1/body:items/where:tags[].displayName", value: "Finance" }]);
});

test("several conditions inside one array, at any depth, and an array of single values are bound as stated", async () => {
  const ask = (where) => plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:items": { set: { where } } });
  const owner = await ask({ "users[].identifier": "ann@example.com", "users[].accessRight": "Owner" });
  assert.equal(owner.runnable, true);
  assert.deepEqual(input(owner, "g1/body:items").binding.where.map((condition) => condition.member), ["response:value[].users[].identifier", "response:value[].users[].accessRight"]);
  const nested = await ask({ "subscriptions[].title": "Weekly", "subscriptions[].users[].identifier": "ann@example.com", "admins[]": "bob@example.com" });
  assert.equal(nested.runnable, true);
  assert.equal(input(nested, "g1/body:items").binding.where.length, 3);
});

const lastUsed = "connectionRecency.lastCredentialUsedDateTime";

function connectionSet(where) {
  return plan(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { set: { where } } });
}

function tests(result) {
  return input(result, "g1/path_parameters:connectionId").binding.where.map((condition) => [condition.member, condition.compare, condition.tests, condition.or_absent, condition.applied]);
}

test("a date condition takes an absolute bound and carries it in the binding", async () => {
  const result = await connectionSet({ [lastUsed]: { before: "2026-01-01" } });
  assert.equal(result.runnable, true);
  assert.deepEqual(tests(result), [["response:value[].connectionRecency.lastCredentialUsedDateTime", "date", [{ operator: "before", operand: "2026-01-01" }], undefined, "after-reading"]]);
  const moment = await connectionSet({ [lastUsed]: { after: "2026-01-01T06:00:00+02:00" } });
  assert.deepEqual(tests(moment)[0][2], [{ operator: "after", operand: "2026-01-01T06:00:00+02:00" }]);
});

test("a range, absent and or_absent are accepted, and a number condition takes below and above", async () => {
  const range = await connectionSet({ [lastUsed]: { after: "2023-12-31", before: "2025-01-01" } });
  assert.deepEqual(tests(range)[0][2], [{ operator: "after", operand: "2023-12-31" }, { operator: "before", operand: "2025-01-01" }]);
  const never = await connectionSet({ [lastUsed]: { absent: true } });
  assert.deepEqual(tests(never)[0].slice(2, 4), [[{ operator: "absent", operand: true }], undefined]);
  const either = await connectionSet({ [lastUsed]: { before: "2026-01-01", or_absent: true } });
  assert.deepEqual(tests(either)[0].slice(2, 4), [[{ operator: "before", operand: "2026-01-01" }], true]);
  const numbers = await connectionSet({ usageCount: { above: 2, below: 10 } });
  assert.deepEqual(tests(numbers), [["response:value[].usageCount", "number", [{ operator: "above", operand: 2 }, { operator: "below", operand: 10 }], undefined, "after-reading"]]);
  assert.notEqual(either.plan_sha256, never.plan_sha256);
});

test("a date or number condition refuses a bare value, a foreign operator, two bounds on one side and an unreadable bound", async () => {
  const refused = async (where, pattern) => assert.rejects(connectionSet(where), (error) => error.code === "answers_refused" && pattern.test(error.message) && refusalFacts(error).member === Object.keys(where)[0]);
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
  const result = await plan(goal(["fabric/71"]), {
    "g1/path_parameters:connectionId": { set: { where: { [lastUsed]: { before: "2025-01-01" } } } },
    [`g1/path_parameters:connectionId/where:${lastUsed}`]: { value: { before: "2026-01-01", or_absent: true } },
  });
  assert.deepEqual(tests(result)[0].slice(2, 4), [[{ operator: "before", operand: "2026-01-01" }], true]);
  const asked = await plan(goal(["fabric/71"]));
  const conditions = setOf(asked, "g1/path_parameters:connectionId").conditions;
  assert.ok(conditions.some((condition) => condition.operators?.includes("before")));
  assert.equal(asked.lists["fabric/70"].forms, undefined);
  assert.deepEqual(conditions.find((condition) => condition.member === lastUsed), { member: lastUsed, compare: "date", operators: ["before", "after", "absent", "present"] });
  assert.deepEqual(conditions.find((condition) => condition.member === "usageCount"), { member: "usageCount", compare: "number", operators: ["below", "above", "absent", "present", "equal", "at_least", "at_most"] });
  assert.deepEqual(conditions.find((condition) => condition.member === "displayName"), { member: "displayName", compare: "value", operators: text });
});

const datasetRef = "g1/path_parameters:datasetId";
const inGroup = { "g1/path_parameters:groupId": { match: { name: "ABC" } } };

function datasetSet(where) {
  return plan(goal(["power-bi/184"]), { ...inGroup, [datasetRef]: { set: { where } } });
}

test("a set question offers each child list of the records as one row, and expand gives that list's own conditions", async () => {
  const result = await plan(goal(["power-bi/184"]), inGroup);
  const set = setOf(result, datasetRef);
  assert.ok(set.conditions.some((condition) => condition.compare === "child_list"));
  const rows = set.conditions.filter((condition) => condition.compare === "child_list");
  assert.deepEqual(rows.map((condition) => condition.member), ["power-bi/183", "power-bi/186"]);
  assert.deepEqual(rows[0], { member: "power-bi/183", compare: "child_list", list: "Datasets_GetRefreshHistoryInGroup", conditions: 3 });
  const expanded = await plan(goal(["power-bi/184"]), inGroup, { expand: [{ list: set.conditions_in, child: "power-bi/183" }] });
  assert.equal(expanded.plan_sha256, result.plan_sha256);
  const offered = setOf(expanded, datasetRef).conditions.filter((condition) => condition.compare === "child_list");
  assert.deepEqual(offered[1], rows[1]);
  const history = offered[0];
  assert.equal(history.list, "Datasets_GetRefreshHistoryInGroup");
  assert.deepEqual(history.operators, ["where", "none", "count_where"]);
  assert.deepEqual(history.conditions.map((entry) => entry.member), ["refreshType", "startTime", "status"]);
  assert.ok(history.count_comparisons.includes("at_least"));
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
  const result = await datasetSet({ isRefreshable: true, "power-bi/183": { where: { status: "Failed", refreshType: "scheduled", startTime: { after: "2026-11-01" } } } });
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
  const refused = async (where, pattern, names) => assert.rejects(datasetSet(where), (error) => error.code === "answers_refused" && pattern.test(error.message) && (names === undefined || names.test(offeredNames(error).join(", "))), JSON.stringify(where));
  await refused({ "power-bi/183": "Failed" }, /holding only where/u, /^refreshType, startTime, status$/u);
  await refused({ "power-bi/183": { where: {} } }, /at least one condition/u);
  await refused({ "power-bi/183": { latest: { status: "Failed" } } }, /holding only where/u);
  await refused({ "power-bi/183": { where: { status: "Failed" }, or_absent: true } }, /holding only where/u);
  await refused({ "power-bi/183": { where: { state: "Failed" } } }, /may name only the conditions under members\.$/u, /^refreshType, startTime, status$/u);
  await refused({ "power-bi/183": { where: { requestId: "abc" } } }, /may name only the conditions under members\.$/u, /^refreshType, startTime, status$/u);
  await refused({ "power-bi/183": { where: { "power-bi/183": { where: { status: "Failed" } } } } }, /may name only the conditions under members/u);
  await refused({ "power-bi/999": { where: { status: "Failed" } } }, /may name only the conditions under members\.$/u, /^name, isRefreshable, power-bi\/183 \(Datasets_GetRefreshHistoryInGroup\), power-bi\/186 \([^)]+\)$/u);
  await assert.rejects(plan(goal(["power-bi/184"]), { ...inGroup, [datasetRef]: { set: { where: { "power-bi/183": { where: { status: "Failed" } } } } }, [`${datasetRef}/where:power-bi/183`]: { value: "Failed" } }), refusedAs("g1/path_parameters:datasetId/where:power-bi/183", "no input in this plan has this ref"));
});

test("a child list the corpus does not describe, or binds nothing of from the record, blocks the plan", async () => {
  const undescribed = await datasetSet({ "power-bi/185": { where: { name: "Failed" } } });
  assert.equal(undescribed.runnable, false);
  assert.deepEqual(undescribed.blocked.map((entry) => entry.ref), [`${datasetRef}/where:power-bi/185`]);
  assert.match(undescribed.blocked[0].detail, /power-bi\/185.*not described/u);
  const unbound = await datasetSet({ "power-bi/186": { where: { name: "Failed" } } });
  assert.equal(unbound.runnable, false);
  assert.match(unbound.blocked[0].detail, /binds no input of power-bi\/186 from the record/u);
  assert.equal(unbound.steps.some((step) => step.role === "child_list"), false);
});

const connectionRef = "g1/path_parameters:connectionId";
const typeRef = `${connectionRef}/where:connectionDetails.type`;

function typedConnections(where, extra = {}) {
  return plan(goal(["fabric/71"]), { [connectionRef]: { set: { where } }, ...extra });
}

function itemSet(where, extra = {}) {
  return plan(goal(["fabric/3"]), { ...moveAnswers, "g1/body:items": { set: { where } }, ...extra });
}

test("a condition stated with any_of gives one runnable plan that holds each value under its own ref", async () => {
  const result = await typedConnections({ "connectionDetails.type": { any_of: ["File", "Folder"] } });
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  const condition = input(result, connectionRef).binding.where[0];
  assert.deepEqual([condition.member, condition.value, condition.alternatives.operator], ["response:value[].connectionDetails.type", undefined, "any_of"]);
  assert.deepEqual(condition.alternatives.of.map((alternative) => [alternative.ref, alternative.value]), [[`${typeRef}/each:0`, "File"], [`${typeRef}/each:1`, "Folder"]]);
  assert.deepEqual(result.steps.map((step) => step.key), [connectionRef, "g1"]);
});

test("a condition stated with none_of gives a runnable plan, and one condition takes one of the two forms", async () => {
  const result = await typedConnections({ "connectionDetails.type": { none_of: ["AzureDataLakeStorage"] } });
  assert.equal(result.runnable, true);
  const condition = input(result, connectionRef).binding.where[0];
  assert.deepEqual([condition.alternatives.operator, condition.alternatives.of.map((alternative) => alternative.value)], ["none_of", ["AzureDataLakeStorage"]]);
  await assert.rejects(typedConnections({ "connectionDetails.type": { any_of: ["File"], none_of: ["Folder"] } }), refusedAs("g1/path_parameters:connectionId/where:connectionDetails.type", "several values are stated as an object with one key holding a"));
});

test("each value of any_of and none_of is mapped to an allowed value as a single value is", async () => {
  const taken = await itemSet({ type: { any_of: ["report", "lakehouse"] } });
  assert.equal(taken.runnable, true, JSON.stringify(taken.questions));
  assert.deepEqual(input(taken, "g1/body:items").binding.where[0].alternatives.of.map((alternative) => alternative.value), ["Report", "Lakehouse"]);
});

test("a bare list, an empty list, a list inside a list and a modifier beside the list are refused with the form to use", async () => {
  for (const entry of [["File", "Folder"], { any_of: [] }, { any_of: "File" }, { any_of: [["File", "Folder"]] }, { any_of: [{ none_of: ["File"] }] }, { any_of: ["File"], or_absent: true }]) {
    await assert.rejects(typedConnections({ "connectionDetails.type": entry }), (error) => error.code === "answers_refused" && /any_of/u.test(error.message) && /none_of/u.test(error.message), JSON.stringify(entry));
  }
  await assert.rejects(itemSet({ type: ["report", "lakehouse"] }), refusedAs("g1/body:items/where:type", "several values are stated as an object with one key holding a"));
  await assert.rejects(itemSet({ folderId: ["Q1", "Archive"] }), refusedAs("g1/body:items/where:folderId", "several values are stated as an object with one key holding a"));
  await assert.rejects(typedConnections({ "connectionDetails.type": { any_of: ["File", "Folder"] } }, { [`${typeRef}/each:0`]: { value: { any_of: ["File", "Folder"] } } }), refusedAs("g1/path_parameters:connectionId/where:connectionDetails.type/each:0", "several values are stated as an object with one key holding a"));
});

test("any_of on allowed values maps each word and is not sent as the list's filter, while one value still is", async () => {
  const result = await itemSet({ type: { any_of: ["report", "lakehouse"] } });
  assert.equal(result.runnable, true);
  const condition = input(result, "g1/body:items").binding.where[0];
  assert.deepEqual(condition.alternatives.of.map((alternative) => alternative.value), ["Report", "Lakehouse"]);
  assert.equal(input(result, "g1/body:items/query_parameters:type"), undefined);
  const single = await itemSet({ type: { any_of: ["report"] } });
  assert.equal(input(single, "g1/body:items/query_parameters:type"), undefined);
  const plain = await plan(goal(["fabric/3"]), moveAnswers);
  assert.deepEqual(input(plain, "g1/body:items/query_parameters:type").binding, { kind: "value", value: "Report" });
});

test("a word that maps to no allowed value is asked about at its own ref, and the answer replaces only that value", async () => {
  const asked = await itemSet({ type: { none_of: ["report", "spreadsheet"] } });
  assert.equal(asked.runnable, false);
  assert.deepEqual(asked.questions.map((question) => question.ref), ["g1/body:items/where:type/each:1"]);
  const answered = await itemSet({ type: { none_of: ["report", "spreadsheet"] } }, { "g1/body:items/where:type/each:1": { value: "lakehouse" } });
  assert.equal(answered.runnable, true);
  assert.deepEqual(input(answered, "g1/body:items").binding.where[0].alternatives.of.map((alternative) => alternative.value), ["Report", "Lakehouse"]);
});

test("each value of an identity condition is looked up in its own step, ordered before the selection", async () => {
  const found = await itemSet({ folderId: { any_of: [{ match: { displayName: "Q1" } }, "f-9"] } });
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
  assert.ok(set.conditions.some((condition) => condition.operators?.includes("any_of")));
  assert.ok(set.conditions.every((condition) => JSON.stringify(condition.operators) === JSON.stringify(condition.compare === "value" ? text : several)));
  const perRecord = setOf(await plan(goal(["fabric/49"])));
  assert.equal(perRecord.conditions.some((condition) => condition.operators?.includes("any_of")), false);
  assert.ok(perRecord.conditions.every((condition) => JSON.stringify(condition.operators) === JSON.stringify(["absent", "present"])));
  const history = setOf(await plan(goal(["power-bi/184"]), inGroup, { expand: [{ list: "power-bi/160", child: "power-bi/183" }] }), datasetRef).conditions[2];
  assert.deepEqual(history.operators, ["where", "none", "count_where"]);
});

test("several values are refused for a condition looked up for each record, and none_of is refused inside a child list", async () => {
  const perRecord = plan(goal(["fabric/49"]), { "g1/body:items": { set: { where: { folderId: { any_of: [{ match: { displayName: "Q1" } }, { match: { displayName: "Archive" } }] } } } } });
  await assert.rejects(perRecord, (error) => error.code === "answers_refused" && /one value only/u.test(error.message));
  const included = await datasetSet({ "power-bi/183": { where: { status: { any_of: ["Failed", "Completed"] } } } });
  assert.equal(included.runnable, true);
  assert.deepEqual(input(included, datasetRef).binding.where[0].child.where[0].alternatives.of.map((alternative) => alternative.value), ["Failed", "Completed"]);
  await assert.rejects(datasetSet({ "power-bi/183": { where: { status: { none_of: ["Failed"] } } } }), (error) => error.code === "answers_refused" && /no record of that list/u.test(error.message));
});

test("none_of on a field inside a list of the record stands alone on that list", async () => {
  const alone = await itemSet({ "tags[].displayName": { none_of: ["Finance"] }, type: "report" });
  assert.equal(alone.runnable, true);
  const otherList = await itemSet({ "tags[].displayName": { none_of: ["Finance"] }, "users[].identifier": "ann@example.com" });
  assert.equal(otherList.runnable, true);
  await assert.rejects(itemSet({ "tags[].displayName": { none_of: ["Finance"] }, "tags[].id": "tag-oth" }), (error) => error.code === "answers_refused" && /tags\[\]\.displayName, tags\[\]\.id/u.test(error.message));
  const included = await itemSet({ "tags[].displayName": { any_of: ["Finance", "Other"] }, "tags[].id": "tag-oth" });
  assert.equal(included.runnable, true);
});

test("a nested set accepts alternatives resolved from a related list", async () => {
  const outer = { "g1/path_parameters:workspaceId": { set: "all" } };
  const assignment = "g1/path_parameters:workspaceRoleAssignmentId";
  const own = await plan(goal(["fabric/77"]), { ...outer, [assignment]: { set: { where: { "principal.userDetails.userPrincipalName": { none_of: ["kelly@example.com"] } } } } });
  assert.equal(own.runnable, true, JSON.stringify(own.blocked));
  assert.equal((await plan(goal(["fabric/77"]), { ...outer, [assignment]: { set: { where: { "grant.origin.folderId": { any_of: [{ match: { displayName: "Q1" } }] } } } } })).runnable, true);
});

const workspaceRef = "g1/path_parameters:workspaceId";
const nameRef = `${workspaceRef}/where:displayName`;

function workspaceSet(where, extra = {}) {
  return plan(goal(["fabric/22"]), { [workspaceRef]: { set: { where } }, ...extra });
}

test("a text condition stated as contains, starts_with or ends_with gives one runnable plan that holds how it is compared", async () => {
  const result = await workspaceSet({ displayName: { contains: "Test" } });
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  assert.deepEqual(input(result, workspaceRef).binding.where, [{ member: "response:value[].displayName", compare: "value", applied: "after-reading", ref: nameRef, tests: [{ operator: "contains", operand: "Test" }] }]);
  assert.deepEqual(result.steps.map((step) => step.key), [workspaceRef, "g1"]);
  for (const operator of ["starts_with", "ends_with"]) {
    const other = await workspaceSet({ displayName: { [operator]: "test" } });
    assert.equal(other.runnable, true);
    assert.deepEqual(input(other, workspaceRef).binding.where[0].tests, [{ operator, operand: "test" }]);
  }
  const whole = await workspaceSet({ displayName: "Test" });
  assert.deepEqual([input(whole, workspaceRef).binding.where[0].value, input(whole, workspaceRef).binding.where[0].tests], ["Test", undefined]);
});

test("a fragment refuses any other object, and a condition that is not text or is an exact value takes none", async () => {
  const form = (pattern) => (error) => error.code === "answers_refused" && pattern.test(error.message);
  for (const entry of [{ matches: "Test" }, { starts_with: "Test", ends_with: "Test" }, { contains: "" }, { contains: "  " }, { contains: 5 }, { contains: ["Test"] }, { contains: { contains: "Test" } }, { contains: "Test", or_absent: true }, {}]) {
    await assert.rejects(workspaceSet({ displayName: entry }), form(/An exact match is \{"<member>": "<text>"\}\. There are no wildcards or patterns\. This condition takes: starts_with, ends_with, contains/u), JSON.stringify(entry));
  }
  await assert.rejects(itemSet({ type: { contains: "Report" } }), form(/one value, or as an object with exactly one of these keys: absent, any_of, none_of/u));
  await assert.rejects(typedConnections({ [lastUsed]: { contains: "2026" } }), form(/this condition takes only: before, after, absent/u));
  await assert.rejects(itemSet({ folderId: { contains: "Q1" } }), refusedAs("g1/body:items/where:folderId", "this condition is stated as the ID the person gave, as {"));
  await assert.rejects(typedConnections({ timeZoneId: { contains: "Pacific" } }), form(/compared as a whole/u));
  const exact = await typedConnections({ timeZoneId: "Pacific Standard Time" });
  assert.equal(exact.runnable, true);
});

test("a fragment answered on the condition's own ref is read the same way, and the question lists the fragment operators on text conditions only", async () => {
  const result = await workspaceSet({ displayName: "Test" }, { [nameRef]: { value: { starts_with: "Test" } } });
  assert.deepEqual(input(result, workspaceRef).binding.where[0].tests, [{ operator: "starts_with", operand: "Test" }]);
  const set = setOf(await plan(goal(["fabric/71"])), connectionRef);
  assert.ok(set.conditions.some((condition) => condition.operators?.includes("starts_with")));
  assert.deepEqual(set.conditions.find((condition) => condition.member === "displayName").operators, text);
  assert.deepEqual(set.conditions.find((condition) => condition.member === "timeZoneId"), { member: "timeZoneId", compare: "value", operators: several });
  assert.deepEqual(set.conditions.find((condition) => condition.member === lastUsed).operators, ["before", "after", "absent", "present"]);
  const noText = setOf(await plan(goal(["fabric/49"])));
  assert.equal(noText.conditions.some((condition) => condition.compare === "value"), noText.conditions.some((condition) => condition.operators?.includes("starts_with")));
});

test("a fragment is taken as an entry of any_of and none_of, inside a list of the record and inside a child-list condition", async () => {
  const either = await typedConnections({ displayName: { any_of: ["Lake", { starts_with: "Test" }] } });
  assert.equal(either.runnable, true, JSON.stringify(either.questions));
  const alternatives = input(either, connectionRef).binding.where[0].alternatives;
  assert.deepEqual(alternatives.of.map((alternative) => [alternative.ref, alternative.value, alternative.tests]), [[`${connectionRef}/where:displayName/each:0`, "Lake", undefined], [`${connectionRef}/where:displayName/each:1`, undefined, [{ operator: "starts_with", operand: "Test" }]]]);
  const except = await typedConnections({ displayName: { none_of: [{ contains: "Test" }] } });
  assert.equal(except.runnable, true);
  await assert.rejects(typedConnections({ displayName: { any_of: ["Lake", { starts_with: "Test", contains: "Lake" }] } }), refusedAs("g1/path_parameters:connectionId/where:displayName/each:1", "a text condition is stated as one value, compared with the whole"));
  const inArray = await itemSet({ "tags[].displayName": { starts_with: "Fin" } });
  assert.equal(inArray.runnable, true);
  assert.deepEqual(input(inArray, "g1/body:items").binding.where[0].tests, [{ operator: "starts_with", operand: "Fin" }]);
  const inChild = await datasetSet({ "power-bi/183": { where: { status: { starts_with: "Fail" } } } });
  assert.equal(inChild.runnable, true, JSON.stringify(inChild.questions));
  assert.deepEqual(input(inChild, datasetRef).binding.where[0].child.where[0].tests, [{ operator: "starts_with", operand: "Fail" }]);
});

const sourceItem = {
  "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } },
  "g1/path_parameters:itemId": { match: { displayName: "Sales" } },
};
const target = (step) => ({
  [`${step}/path_parameters:workspaceId`]: { match: { displayName: "XYZ" } },
  [`${step}/body:displayName`]: { value: "Sales copy" },
  [`${step}/body:type`]: { value: "Report" },
});
const definitionLeaves = (step) => ["format", "parts[].path", "parts[].payload", "parts[].payloadType"].map((leaf) => `${step}/body:definition.${leaf}`);

test("content an earlier goal returns fills the later goal's input, is proposed, and nothing asks for it", async () => {
  const asked = await plan(goal(["fabric/365", "fabric/344"]), sourceItem);
  assert.deepEqual(asked.questions.map((question) => question.ref).sort(), ["g2/body:displayName", "g2/body:type", "g2/path_parameters:workspaceId"]);
  const result = await plan(goal(["fabric/365", "fabric/344"]), { ...sourceItem, ...target("g2") });
  assert.equal(result.runnable, true);
  assert.deepEqual(input(result, "g2/body:definition"), { ref: "g2/body:definition", step: "g2", member: "body:definition", kind: "person", required: false, state: "supplied_by_step", binding: { kind: "hand_over", step: "g1", returns: "response:definition" } });
  assert.deepEqual(result.proposed, [{ ref: "g2/body:definition", step: "g1", content: { instead: definitionLeaves("g2") } }]);
  for (const leaf of definitionLeaves("g2")) assert.equal(input(result, leaf), undefined);
  assert.deepEqual(result.optional, []);
  assert.deepEqual(result.steps.find((step) => step.key === "g2").after.includes("g1"), true);
});

test("an answer on any member of the input replaces the whole proposal, and a read that is not an earlier goal proposes nothing", async () => {
  const stated = await plan(goal(["fabric/365", "fabric/344"]), { ...sourceItem, ...target("g2"), "g2/body:definition.format": { value: "PBIR" } });
  assert.equal(input(stated, "g2/body:definition"), undefined);
  assert.deepEqual(stated.proposed, []);
  assert.equal(input(stated, "g2/body:definition.format").state, "stated");
  assert.equal(input(stated, "g2/body:definition.parts[].payload").state, "left_out");
  const own = await plan(goal(["fabric/365", "fabric/344"]), { ...sourceItem, ...target("g2"), "g2/body:definition.parts": { each: [{ path: "a.json", payload: "e30=", payloadType: "InlineBase64" }] } });
  assert.deepEqual([own.proposed, input(own, "g2/body:definition")], [[], undefined]);
  const alone = await plan(goal(["fabric/344"]), target("g1"));
  assert.deepEqual(alone.proposed, []);
  const [written] = alone.written_lists;
  const listed = written.members.map((member) => `${written.ref}[].${member}`);
  assert.deepEqual([...new Set([...alone.optional.map((entry) => entry.ref), ...listed])].sort(), definitionLeaves("g1").sort());
  assert.ok(alone.optional.filter((entry) => listed.includes(entry.ref)).every((entry) => Object.keys(entry).length > 2), "a member the list already names is repeated only with what the list does not say");
  const reversed = await plan(goal(["fabric/344", "fabric/365"]), target("g1"));
  assert.equal(input(reversed, "g1/body:definition"), undefined);
  assert.equal(input(reversed, "g1/body:definition.parts[].payload").state, "left_out");
  await assert.rejects(plan(goal(["fabric/365", "fabric/344"]), { ...sourceItem, ...target("g2"), "g2/body:definition": { value: "x" } }), refusedAs("g2/body:definition", "no input in this plan has this ref"));
});

test("two earlier reads of the content block the input, and required content is not asked for when a read supplies it", async () => {
  const both = await plan(goal(["fabric/365", "fabric/366", "fabric/344"]), target("g3"));
  assert.equal(input(both, "g3/body:definition").state, "blocked");
  assert.deepEqual(both.blocked.map((entry) => entry.ref).filter((ref) => ref === "g3/body:definition"), ["g3/body:definition"]);
  assert.deepEqual(both.proposed, []);
  const without = await plan(goal(["fabric/383"]));
  assert.deepEqual(without.questions.map((question) => question.ref).filter((ref) => ref.includes("definition")).sort(), ["g1/body:definition.parts[].path", "g1/body:definition.parts[].payload"]);
  const supplied = await plan(goal(["fabric/365", "fabric/383"]));
  assert.deepEqual(supplied.questions.map((question) => question.ref).filter((ref) => ref.includes("definition")), []);
  assert.equal(input(supplied, "g2/body:definition").required, true);
  assert.equal(input(supplied, "g2/body:definition").state, "supplied_by_step");
});

test("a set of records is tied to the later goal through the content its read hands over", async () => {
  const answers = {
    "g1/path_parameters:workspaceId": sourceItem["g1/path_parameters:workspaceId"],
    "g1/path_parameters:itemId": { set: { where: { type: "report" } } },
    ...target("g2"),
    "g2/body:displayName": { from_record: { set: "g1/path_parameters:itemId", member: "displayName" } },
    "g2/body:type": { value: "report" },
  };
  const result = await plan(goal(["fabric/365", "fabric/344"]), answers);
  assert.equal(result.runnable, true, JSON.stringify([result.questions, result.blocked]));
  assert.deepEqual(result.steps.filter((step) => step.role === "goal").map((step) => step.repeat), ["g1/path_parameters:itemId", "g1/path_parameters:itemId"]);
  assert.equal(input(result, "g2/body:definition").binding.step, "g1");
});

const archive = {
  "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } },
  "g1/body:displayName": { value: "Archive" },
};
const everyReportInto = { set: { where: { type: "report" } } };
const intoQ1 = { match: { displayName: "Q1" } };
const pipeline = {
  "g1/body:displayName": { value: "Release" },
  "g2/body:workspaceId": { match: { displayName: "ABC" } },
};

test("a goal that runs once before a set is accepted when it hands a value to the set's goals", async () => {
  const filling = await plan(goal(["fabric/6", "fabric/3"]), { ...archive, "g2/body:targetFolderId": { returned: { step: "g1", member: "id" } }, "g2/body:items": everyReportInto });
  assert.equal(filling.runnable, true);
  assert.deepEqual(filling.set.once, ["g1"]);
  assert.equal(filling.set.fills, true);
  assert.deepEqual(input(filling, "g2/body:targetFolderId").binding, { kind: "hand_over", step: "g1", returns: "response:id" });
  assert.deepEqual(input(filling, "g2/path_parameters:workspaceId").binding, { kind: "context", ref: "g1/path_parameters:workspaceId" });
  assert.deepEqual(filling.steps.filter((step) => step.role === "goal").map((step) => step.repeat), [undefined, "g2/body:items"]);
  const repeating = await plan(goal(["fabric/6", "fabric/7"]), { ...archive, "g2/body:targetFolderId": { returned: { step: "g1", member: "id" } }, "g2/path_parameters:itemId": everyReportInto });
  assert.equal(repeating.runnable, true);
  assert.deepEqual(repeating.set.once, ["g1"]);
  assert.equal(repeating.steps.find((step) => step.key === "g1").repeat, undefined);
  assert.equal(repeating.steps.find((step) => step.key === "g2").repeat, "g2/path_parameters:itemId");
  const asked = await plan(goal(["fabric/6", "fabric/7"]), { "g1/path_parameters:workspaceId": archive["g1/path_parameters:workspaceId"], "g2/body:targetFolderId": { returned: { step: "g1", member: "id" } }, "g2/path_parameters:itemId": everyReportInto });
  assert.equal(asked.questions.find((question) => question.ref === "g1/body:displayName").answer_forms.from_record, undefined);
  const perReport = await plan(goal(["fabric/6", "fabric/7"]), { ...archive, "g2/body:targetFolderId": { returned: { step: "g1", member: "id" } }, "g2/path_parameters:itemId": everyReportInto, "g1/body:displayName": { from_record: { set: "g2/path_parameters:itemId", member: "displayName" } } });
  assert.deepEqual(perReport.steps.filter((step) => step.role === "goal").map((step) => step.repeat), ["g2/path_parameters:itemId", "g2/path_parameters:itemId"]);
});

test("independent once goals keep their position around scalar and bulk selections", async () => {
  const own = { "g2/path_parameters:workspaceId": { match: { displayName: "ABC" } } };
  for (const [operation, slot] of [["fabric/3", "g2/body:items"], ["fabric/7", "g2/path_parameters:itemId"]]) {
    const before = await plan(goal(["fabric/6", operation]), { ...archive, ...own, [slot]: everyReportInto, "g2/body:targetFolderId": intoQ1 });
    assert.equal(before.runnable, true);
    assert.deepEqual(before.set.once, ["g1"]);
  }
  const after = await plan(goal(["fabric/3", "fabric/6"]), {
    "g1/path_parameters:workspaceId": archive["g1/path_parameters:workspaceId"], "g1/body:items": everyReportInto, "g1/body:targetFolderId": intoQ1,
    "g2/path_parameters:workspaceId": archive["g1/path_parameters:workspaceId"], "g2/body:displayName": archive["g1/body:displayName"],
  });
  assert.equal(after.runnable, true);
  assert.deepEqual(after.set.once, ["g2"]);
});

test("a lookup that needs a value a goal that runs once returns is planned for the run, not blocked", async () => {
  const result = await plan(goal(["fabric/8", "fabric/10"]), { ...pipeline, "g2/path_parameters:stageId": { match: { displayName: "Test" } } });
  assert.equal(result.runnable, true);
  assert.deepEqual(result.blocked, []);
  assert.equal(result.set, undefined);
  const lookup = result.steps.find((step) => step.key === "g2/path_parameters:stageId");
  assert.equal(lookup.role, "lookup");
  assert.deepEqual(lookup.after, ["g1"]);
  assert.deepEqual(input(result, "g2/path_parameters:deploymentPipelineId").binding, { kind: "hand_over", step: "g1", returns: "response:id" });
  const everyWorkspace = await plan(goal(["fabric/8", "fabric/10"]), { ...pipeline, "g2/body:workspaceId": { set: "all" }, "g2/path_parameters:stageId": { match: { displayName: "Test" } } });
  assert.equal(everyWorkspace.runnable, true);
  assert.deepEqual(everyWorkspace.set.once, ["g1"]);
});

test("a selection lists which earlier goal supplies its inventory context", async () => {
  const everyStage = await plan(goal(["fabric/8", "fabric/10"]), { ...pipeline, "g2/path_parameters:stageId": { set: "all" } });
  assert.equal(everyStage.runnable, true);
  assert.deepEqual(everyStage.set.after, ["g1"]);
});

test("a runnable plan whose set is written to keeps its set in the plan, and the reply leaves the set and its carry-on text to the confirmation", async () => {
  const { planView } = await import("../dist/src/planning/index.js");
  const internal = await plan(goal(["fabric/22"]), { "g1/path_parameters:workspaceId": { set: "all" } });
  const written = planView(internal);
  assert.equal(written.runnable, true);
  assert.equal(internal.set.ref, "g1/path_parameters:workspaceId");
  assert.equal(written.set, undefined);
  assert.doesNotMatch(JSON.stringify(written), /on_failure|carries on/u);
  const read = planView(await plan(goal(["fabric/2"]), { "g1/path_parameters:workspaceId": { set: "all" } }));
  assert.equal(read.set, undefined);
});

test("a plan request takes any number of answers", () => {
  const answers = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`g${index + 1}/path_parameters:workspaceId`, { match: { displayName: "ABC" } }]));
  assert.equal(Object.keys(parsePlanRequest({ goal: goal(["fabric/2"]), answers }).answers).length, 1000);
});

test("goals with the same optional inputs list them once, and each ref is the goal with the member", async () => {
  const { planView } = await import("../dist/src/planning/index.js");
  const result = await plan(goal(["fabric/2", "fabric/2"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g2/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" } });
  assert.deepEqual(result.optional.map((entry) => entry.ref), ["g1/query_parameters:type", "g2/query_parameters:type"]);
  const view = planView(result);
  const rows = rowsOf(view.optional);
  assert.deepEqual(rows.map((row) => row.ref), ["g1/query_parameters:type", "g2/query_parameters:type"]);
  assert.equal(rows[0].form, rows[1].form);
  assert.deepEqual(view.forms[rows[0].form], { values: "v1" });
  assert.deepEqual(view.values.v1, ["DataPipeline", "Lakehouse", "Report", "SemanticModel", "GraphModel", "MLModel"]);
});

test("goals with the same inputs are planned once per goal, each binding naming its own goal's refs, and the reply shows none of them", async () => {
  const { planView } = await import("../dist/src/planning/index.js");
  const result = await plan(goal(["fabric/2", "fabric/2", "fabric/2"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g2/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g3/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" } });
  const view = planView(result);
  assert.equal(view.inputs, undefined);
  const binding = (ref) => result.inputs.find((entry) => entry.ref === ref).binding;
  for (const key of ["g1", "g2"]) assert.deepEqual(binding(`${key}/path_parameters:workspaceId`), { kind: "select", step: `${key}/path_parameters:workspaceId`, match: { "response:value[].displayName": "ABC" } });
  assert.equal(binding("g3/path_parameters:workspaceId").ref, "g1/path_parameters:workspaceId");
  const shown = (entry) => ({ ref: entry.ref, kind: entry.kind, required: entry.required, state: entry.state, ...(entry.binding === undefined ? {} : { binding: entry.binding }) });
  assert.deepEqual(inputEntries(result), result.inputs.filter((entry) => entry.binding?.kind !== "same_record" && !result.optional.some((optional) => optional.ref === entry.ref)).map(shown));
});

test("the steps stay in the plan in the planner's order, and the reply does not repeat them", async () => {
  const { planView } = await import("../dist/src/planning/index.js");
  const workspace = { match: { displayName: "ABC" } };
  const result = await plan(goal(["fabric/2", "fabric/2", "fabric/2"]), { "g1/path_parameters:workspaceId": workspace, "g2/path_parameters:workspaceId": workspace, "g3/path_parameters:workspaceId": workspace });
  const view = planView(result);
  assert.equal(view.steps, undefined);
  assert.equal(view.steps_grouped, undefined);
  assert.deepEqual(result.steps.filter((step) => step.role === "goal").map((step) => step.key), ["g1", "g2", "g3"]);
  assert.deepEqual(stepEntries(result).map((step) => [step.step, step.operation, step.role, step.after ?? []]), result.steps.map((step) => [step.key, step.operation, step.role, [...step.after]]));
});

test("each goal runs after the goal before it", async () => {
  const result = await plan(goal(["fabric/2", "fabric/3", "fabric/2"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } });
  const goals = result.steps.filter((step) => step.role === "goal");
  for (const [index, step] of goals.entries()) {
    if (index === 0) continue;
    assert.equal(step.after[0], goals[index - 1].key, `${step.key} no longer runs first after ${goals[index - 1].key}`);
  }
});

test("a plan keeps each step's operation facts, and the reply repeats neither operations, steps nor serves", async () => {
  const { planView } = await import("../dist/src/planning/index.js");
  const fact = (step) => ({ name: step.name, effect: step.effect, ...(step.source === undefined ? {} : { list: step.source.collection, scope: step.source.scope, paging: step.source.paging.by }) });
  for (const result of [
    await plan(goal(["fabric/2", "fabric/2"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g2/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" } }),
    await plan(goal(["fabric/1", "fabric/2"]), { "g2/path_parameters:workspaceId": { match: { displayName: "ABC" } } }),
  ]) {
    const view = planView(result);
    assert.equal(view.operations, undefined);
    assert.equal(view.steps, undefined);
    for (const step of result.steps) {
      const { name, effect, list, scope, paging } = stepEntries(result).find((entry) => entry.step === step.key);
      assert.deepEqual(Object.fromEntries(Object.entries({ name, effect, list, scope, paging }).filter(([, value]) => value !== undefined)), fact(step), step.key);
    }
    assert.doesNotMatch(JSON.stringify(view), /"serves"/u);
  }
});

test("the conditions of a list are carried once in the plan, and every question on that list refers to them", async () => {
  const result = await plan(goal(["fabric/3", "fabric/52"]));
  const onItems = result.questions.filter((question) => question.answer_forms.set?.conditions_in === "fabric/2");
  assert.ok(onItems.length >= 2, JSON.stringify(result.questions.map((question) => question.ref)));
  assert.deepEqual(Object.keys(result.lists), ["fabric/1", "fabric/2"]);
  assert.equal(result.questions.filter((question) => question.answer_forms.set?.conditions_in === "fabric/1").length, 2);
  assert.equal(result.lists["fabric/2"].list, "/v1/workspaces/{workspaceId}/items (fabric/2)");
  assert.ok(result.lists["fabric/2"].conditions.length > 5);
  assert.ok(onItems.every((question) => question.answer_forms.set.conditions === undefined));
  const { planView } = await import("../dist/src/planning/index.js");
  assert.equal(planView(result).lists, undefined);
  assert.deepEqual(Object.keys(planView(await plan(goal(["fabric/3", "fabric/52"]), {}, { lists: true })).lists), ["fabric/1", "fabric/2"]);
});

test("an optional input with allowed values is listed with those values", async () => {
  const result = await plan(goal(["fabric/2"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } });
  assert.deepEqual(result.optional, [{ ref: "g1/query_parameters:type", values: ["DataPipeline", "Lakehouse", "Report", "SemanticModel", "GraphModel", "MLModel"] }]);
});

test("each value of any_of or none_of is recorded as applied after reading, without the list's filter", async () => {
  const result = await plan(goal(["fabric/3"]), { "g1/body:items": { set: { where: { type: { any_of: ["report", "lakehouse"] } } } } });
  const condition = result.inputs.find((entry) => entry.ref === "g1/body:items").binding.where[0];
  assert.deepEqual([condition.applied, condition.filter], ["after-reading", undefined]);
  assert.deepEqual(condition.alternatives.of.map((entry) => [entry.value, entry.applied, entry.filter]), [["Report", "after-reading", undefined], ["Lakehouse", "after-reading", undefined]]);
  const single = await plan(goal(["fabric/3"]), { "g1/body:items": { set: { where: { type: "report" } } } });
  const one = single.inputs.find((entry) => entry.ref === "g1/body:items").binding.where[0];
  assert.deepEqual([one.applied, one.filter], ["filter", { input: "query_parameters:type" }]);
});

test("an allowed value the given word does not settle is never chosen: the plan asks, with the question to put to the person, the values with their names, and the likely ones first as a suggestion", async () => {
  const workspace = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };
  const by = (type) => ({ ...workspace, "g1/path_parameters:workspaceRoleAssignmentId": { set: { where: { "principal.type": type } } } });
  const asked = await plan(goal(["fabric/77"]), by("ServicePrincpal"));
  assert.equal(asked.runnable, false);
  const question = asked.questions.find((entry) => entry.answer_forms.clarify !== undefined);
  assert.equal(question.kind, "condition");
  assert.deepEqual(question.answer_forms.values.slice().sort(), ["Group", "ServicePrincipal", "User"]);
  assert.deepEqual(question.answer_forms.meanings, { ServicePrincipal: ["App registration", "application"] });
  assert.deepEqual(question.answer_forms.clarify.likely, ["ServicePrincipal"]);
  assert.equal(question.answer_forms.values[0], "ServicePrincipal");
  assert.match(question.answer_forms.clarify.ask_the_person, /^For type, which do you mean: ServicePrincipal \(App registration or application\), or another of the 3 allowed values\?$/u);
  assert.equal(question.answer_forms.clarify.says, undefined);
  assert.match(question.answer_forms.clarify.why, /is none of the allowed values/u);
  const { planView } = await import("../dist/src/planning/index.js");
  const shown = planView(asked);
  const row = rowsOf(shown.questions).find((entry) => entry.ref === question.ref);
  assert.equal(row.ask, `${question.answer_forms.clarify.why} ${question.answer_forms.clarify.ask_the_person}`);
  assert.deepEqual(shown.forms[row.form], { values: shown.forms[row.form].values });
  assert.deepEqual(shown.values[shown.forms[row.form].values], question.answer_forms.values);
  assert.equal(asked.inputs.find((entry) => entry.ref === "g1/path_parameters:workspaceRoleAssignmentId").binding.where[0].value, undefined);
  const settled = await plan(goal(["fabric/77"]), { ...by("ServicePrincpal"), [question.ref]: { value: "app registration" } });
  const where = settled.inputs.find((entry) => entry.ref === "g1/path_parameters:workspaceRoleAssignmentId").binding.where[0];
  assert.deepEqual([settled.runnable, where.value, where.mapped_from], [true, "ServicePrincipal", "app registration"]);
  const plain = await plan(goal(["fabric/77"]), by("group"));
  assert.equal(plain.inputs.find((entry) => entry.ref === "g1/path_parameters:workspaceRoleAssignmentId").binding.where[0].mapped_from, undefined);
  assert.equal((await plan(goal(["fabric/77"]), by("ServicePrincipal"))).runnable, true);
});

test("a condition maps the person's word through the names the corpus gives its allowed values", async () => {
  const answers = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g1/path_parameters:workspaceRoleAssignmentId": { set: { where: { "principal.type": "app registration" } } } };
  const result = await plan(goal(["fabric/77"]), answers);
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  assert.equal(result.inputs.find((entry) => entry.ref === "g1/path_parameters:workspaceRoleAssignmentId").binding.where[0].value, "ServicePrincipal");
});

test("a choice's branch carries a member's forms only where that branch requires it or the member is required on its own, and refers to forms the reply already shows", async () => {
  const { PlanForms } = await import("../dist/src/planning/build-forms.js");
  const { ReplyForms } = await import("../dist/src/planning/reply-tables.js");
  const forms = new PlanForms({}, {}, {});
  const question = { ref: "g1/choice:body:payload", kind: "choice", ask: "Which?", why: "", answer_forms: { branch: [
    { value: "Restore", members: ["body:payload.itemId", "body:payload.name"], optional: ["body:payload.itemId", "body:payload.name"] },
    { value: "ById", members: ["body:payload.itemId"] },
    { value: "Named", members: ["body:payload.name"], optional: ["body:payload.name"] },
  ] } };
  const shown = new Map([["body:payload.itemId", { ask: "Which item?", answer_forms: { id: "id", same_as: ["g1/path_parameters:itemId"] } }], ["body:payload.name", { ask: "Which name?", answer_forms: { value: true } }]]);
  const own = { ref: "g1/path_parameters:itemId", kind: "identity", ask: "Which item?", why: "", answer_forms: { id: "id" } };
  const reply = new ReplyForms();
  const ownKey = reply.form(own.answer_forms);
  const choiceKey = reply.form(forms.withMemberForms(question, shown, new Set(["body:payload.name"])).answer_forms);
  const bodies = reply.toJson().forms;
  const { branch } = bodies[choiceKey];
  assert.equal(branch.under, "body:payload.");
  const [restore, byId, named] = rowsOf(branch);
  const nameKey = restore.forms.name;
  assert.deepEqual(restore, { branch: "Restore", members: ["itemId", "name"], optional: ["itemId", "name"], forms: { name: nameKey } });
  assert.deepEqual(byId, { branch: "ById", members: ["itemId"], optional: null, forms: { itemId: ownKey } });
  assert.deepEqual(named, { branch: "Named", members: ["name"], optional: ["name"], forms: { name: nameKey } });
  assert.deepEqual(bodies[nameKey], { value: true });
  assert.deepEqual(bodies[ownKey], { id: true });
});
