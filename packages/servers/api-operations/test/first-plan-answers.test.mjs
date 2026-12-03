import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { plannedConditions } from "../dist/src/runs/condition-sentences.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { planningCorpus } from "./fixtures/chains.mjs";
import { sharedRuntime } from "./support/corpus.mjs";

const corpus = planningCorpus();
const tools = JSON.parse(await readFile(new URL("../config/tools.json", import.meta.url), "utf8")).tools;
const inWorkspace = { "g1/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } } };

function plan(operations, answers) {
  return buildPlan(corpus, parsePlanRequest({ goal: { operations, need: { said: "sweep" } }, answers }));
}

async function refusal(promise) {
  try { await promise; } catch (error) { return error; }
  assert.fail("the plan was not refused");
}

test("an unknown ref is refused with the plan's valid refs, each with its kind and answer forms, and says the list depends on the answers given", async () => {
  const error = await refusal(plan(["fabric/2"], { "g1/workspace": { from: "person", said: "ABC", match: { displayName: "ABC" } } }));
  assert.equal(error.code, "answer_ref_unknown");
  assert.match(error.message, /g1\/workspace/u);
  assert.match(error.message, /details\.valid_refs/u);
  assert.match(error.message, /not final/u);
  const asked = await plan(["fabric/2"], {});
  const refs = error.details.valid_refs;
  for (const question of asked.questions) assert.deepEqual(refs.find((entry) => entry.ref === question.ref)?.answer_forms, question.answer_forms, question.ref);
  for (const optional of asked.optional) assert.equal(refs.find((entry) => entry.ref === optional.ref)?.kind, optional.kind, optional.ref);
  assert.ok(refs.every((entry) => typeof entry.ref === "string"));
  assert.doesNotMatch(JSON.stringify(error.details), /"lists"/u);
});

test("the valid refs follow the answers given: a stated input is listed as stated, and refs its answer adds are listed too", async () => {
  const error = await refusal(plan(["fabric/2"], { ...inWorkspace, "g1/unknown": { from: "person", said: "x", value: "x" } }));
  const workspace = error.details.valid_refs.find((entry) => entry.ref === "g1/path_parameters:workspaceId");
  assert.equal(workspace.state, "stated");
  assert.ok(error.details.valid_refs.some((entry) => entry.ref === "g1/list" && entry.kind === "condition" && entry.state === undefined && entry.answer_forms.set.conditions_in !== undefined));
});

test("the valid refs keep an answered own list, a proposed input and the inputs a proposed content stands for, since an answer on each is taken", async () => {
  const unknown = { "g9/unknown": { from: "person", said: "x", value: "x" } };
  const listed = await refusal(plan(["fabric/2"], { ...inWorkspace, ...unknown, "g1/list": { from: "person", said: "every dataset", set: { where: { type: "dataset" } } } }));
  assert.ok(listed.details.valid_refs.some((entry) => entry.ref === "g1/list" && entry.kind === "condition" && entry.state === "set" && entry.answer_forms.set.conditions_in !== undefined));
  const handed = await refusal(buildPlan(corpus, parsePlanRequest({ goal: { operations: ["fabric/20", "fabric/21"], need: { said: "create workspace Lab and describe it" } }, answers: { ...unknown, "g1/body:displayName": { from: "person", said: "create workspace Lab", value: "Lab" } } })));
  assert.deepEqual(handed.details.valid_refs.find((entry) => entry.ref === "g2/path_parameters:workspaceId")?.state, "supplied_by_step");
  const said = "copy the Sales report from workspace ABC";
  const copied = await refusal(buildPlan(corpus, parsePlanRequest({ goal: { operations: ["fabric/365", "fabric/344"], need: { said } }, answers: { ...unknown, "g1/path_parameters:workspaceId": { from: "person", said, match: { displayName: "ABC" } }, "g1/path_parameters:itemId": { from: "person", said, match: { displayName: "Sales" } } } })));
  const leaves = copied.details.valid_refs.filter((entry) => entry.ref.startsWith("g2/body:definition."));
  assert.deepEqual(leaves.map((entry) => entry.ref).sort(), ["format", "parts[].path", "parts[].payload", "parts[].payloadType"].map((leaf) => `g2/body:definition.${leaf}`));
  assert.ok(leaves.every((entry) => entry.state === "supplied_by_step"));
  assert.equal(copied.details.valid_refs.some((entry) => entry.ref === "g2/body:definition"), false);
});

test("a plan says how the run will read each stated condition, on a read's own list and on a set a write takes, before anything runs", async () => {
  const read = await plan(["fabric/2"], { ...inWorkspace, "g1/list": { from: "person", said: "every dataset named Test", set: { where: { type: "dataset", displayName: { contains: "Test" } } } } });
  const readAs = plannedConditions(read).conditions_read_as;
  assert.equal(typeof readAs.says, "string");
  assert.deepEqual(Object.keys(readAs.refs), ["g1/list"]);
  assert.match(readAs.refs["g1/list"][0], /"SemanticModel" \(from the word "dataset"\)/u);
  assert.match(readAs.refs["g1/list"][1], /displayName contains "Test"/u);
  const write = await plan(["fabric/3"], { ...inWorkspace, "g1/body:items": { from: "person", said: "every report except Draft", set: { where: { displayName: { none_of: ["Draft"] } } } } });
  const writeAs = plannedConditions(write).conditions_read_as;
  assert.deepEqual(Object.keys(writeAs.refs), ["g1/body:items"]);
  assert.match(writeAs.refs["g1/body:items"][0], /is none of: "Draft"\. A record without it is selected\./u);
  assert.deepEqual(plannedConditions(await plan(["fabric/2"], {})), {});
});

test("operation_plan answered on the first call is runnable, small, and carries its conditions read as sentences", async () => {
  const api = await sharedRuntime();
  const said = "workspaces whose name contains Analytics";
  const reply = await operationHandlers.operation_plan(api, { goal: { operations: ["fabric/106"], need: { said } }, answers: { "g1/list": { from: "person", said, set: { where: { displayName: { contains: "Analytics" } } } } } });
  assert.equal(reply.runnable, true);
  assert.equal(reply.lists, undefined);
  assert.match(reply.conditions_read_as.refs["g1/list"][0], /displayName contains "Analytics"/u);
  assert.deepEqual(reply.steps[0].where.map((condition) => condition.tests), [[{ operator: "contains", operand: "Analytics" }]]);
});

test("the answers descriptions invite answers on the first call and promise the valid refs on a wrong one", () => {
  const answers = (name) => tools.find((tool) => tool.name === name).input_schema.properties.answers.description;
  assert.match(answers("operation_plan"), /Answer on the first call when the person's words already state/u);
  assert.match(answers("operation_plan"), /refused with the valid ones/u);
  assert.match(answers("operation_run"), /refused with the valid ones/u);
  assert.doesNotMatch(answers("operation_plan"), /refs the plan returned\.$/u);
});
