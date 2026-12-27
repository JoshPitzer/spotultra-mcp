import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { plannedConditions } from "../dist/src/runs/condition-sentences.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { planningCorpus } from "./fixtures/chains/planning-corpus.mjs";
import { sharedRuntime } from "./support/corpus.mjs";
import { formOf, planOf, rowsOf, stepEntries } from "./support/plan-groups.mjs";
import { planView } from "../dist/src/planning/index.js";
import { refusedRef } from "./support/refusals.mjs";

const corpus = planningCorpus();
const tools = JSON.parse(await readFile(new URL("../config/tools.json", import.meta.url), "utf8")).tools;
const inWorkspace = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

function plan(operations, answers) {
  return buildPlan(corpus, parsePlanRequest({ goal: { operations }, answers }));
}

async function refusal(promise) {
  try { await promise; } catch (error) { return error; }
  assert.fail("the plan was not refused");
}

function validRefs(error) {
  return rowsOf(error.details.reply.valid_refs);
}

test("an unknown ref is refused naming that ref, with the plan's valid refs and the forms of those asked", async () => {
  const error = await refusal(plan(["fabric/2"], { "g1/workspace": { match: { displayName: "ABC" } } }));
  assert.equal(error.code, "answers_refused");
  assert.equal(refusedRef(error), "g1/workspace");
  assert.equal(error.message, "g1/workspace: no input in this plan has this ref.");
  const asked = await plan(["fabric/2"], {});
  const shown = planView(asked);
  const reply = error.details.reply;
  const refs = validRefs(error);
  for (const question of asked.questions) assert.deepEqual(formOf(reply, question.ref), formOf(shown, question.ref), question.ref);
  assert.deepEqual(rowsOf(reply.questions).map((row) => row.ref), rowsOf(shown.questions).map((row) => row.ref));
  assert.ok(!refs.some((entry) => asked.questions.some((question) => question.ref === entry.ref)));
  for (const optional of asked.optional) assert.ok(refs.some((entry) => entry.ref === optional.ref), optional.ref);
  assert.ok(refs.every((entry) => typeof entry.ref === "string"));
  assert.deepEqual(Object.keys(reply).filter((key) => !["questions", "valid_refs", "forms", "values"].includes(key)), []);
});

test("the valid refs follow the answers given: a stated input is listed without a form, and refs its answer adds are listed with theirs", async () => {
  const error = await refusal(plan(["fabric/2"], { ...inWorkspace, "g1/unknown": { value: "x" } }));
  const refs = validRefs(error);
  assert.equal(refs.find((entry) => entry.ref === "g1/path_parameters:workspaceId").form, null);
  assert.equal(typeof formOf(error.details.reply, "g1/list").set, "string");
});

test("the valid refs keep an answered own list, a proposed input and the inputs a proposed content stands for, since an answer on each is taken", async () => {
  const unknown = { "g9/unknown": { value: "x" } };
  const listed = await refusal(plan(["fabric/2"], { ...inWorkspace, ...unknown, "g1/list": { set: { where: { type: "dataset" } } } }));
  assert.equal(validRefs(listed).find((entry) => entry.ref === "g1/list")?.form, null);
  const handed = await refusal(buildPlan(corpus, parsePlanRequest({ goal: { operations: ["fabric/20", "fabric/21"] }, answers: { ...unknown, "g1/body:displayName": { value: "Lab" } } })));
  assert.equal(validRefs(handed).find((entry) => entry.ref === "g2/path_parameters:workspaceId")?.form, null);
  const copied = await refusal(buildPlan(corpus, parsePlanRequest({ goal: { operations: ["fabric/365", "fabric/344"] }, answers: { ...unknown, "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g1/path_parameters:itemId": { match: { displayName: "Sales" } } } })));
  const leaves = validRefs(copied).filter((entry) => entry.ref.startsWith("g2/body:definition."));
  assert.deepEqual(leaves.map((entry) => entry.ref).sort(), ["format", "parts[].path", "parts[].payload", "parts[].payloadType"].map((leaf) => `g2/body:definition.${leaf}`));
  assert.ok(leaves.every((entry) => (entry.form ?? null) === null));
  assert.equal(validRefs(copied).some((entry) => entry.ref === "g2/body:definition"), false);
});

test("a plan says how the run will read each stated condition, on a read's own list and on a set a write takes, before anything runs", async () => {
  const read = await plan(["fabric/2"], { ...inWorkspace, "g1/list": { set: { where: { type: "dataset", displayName: { contains: "Test" } } } } });
  const readAs = plannedConditions(read).conditions_read_as;
  assert.deepEqual(Object.keys(readAs), ["g1/list"]);
  assert.match(readAs["g1/list"][0], /"SemanticModel" \(from the word "dataset"\)/u);
  assert.match(readAs["g1/list"][1], /displayName contains "Test"/u);
  const write = await plan(["fabric/3"], { ...inWorkspace, "g1/body:items": { set: { where: { displayName: { none_of: ["Draft"] } } } } });
  const writeAs = plannedConditions(write).conditions_read_as;
  assert.deepEqual(Object.keys(writeAs), ["g1/body:items"]);
  assert.match(writeAs["g1/body:items"][0], /is none of: "Draft"\. A record without it is selected\./u);
  assert.deepEqual(plannedConditions(await plan(["fabric/2"], {})), {});
});

test("operation_plan answered on the first call is runnable, small, and carries its conditions read as sentences", async () => {
  const api = await sharedRuntime();
  const request = { goal: { operations: ["fabric/106"] }, answers: { "g1/list": { set: { where: { displayName: { contains: "Analytics" } } } } } };
  const reply = await operationHandlers.operation_plan(api, request);
  assert.equal(reply.runnable, true);
  assert.equal(reply.lists, undefined);
  assert.match(reply.conditions_read_as["g1/list"][0], /displayName contains "Analytics"/u);
  assert.deepEqual(stepEntries(await planOf(api, request))[0].where.map((condition) => condition.tests), [[{ operator: "contains", operand: "Analytics" }]]);
});

test("every tool and each of its parameters has a description", () => {
  for (const tool of tools) {
    for (const [name, schema] of Object.entries(tool.input_schema.properties)) assert.equal(typeof schema.description, "string", `${tool.name}.${name}`);
  }
});
