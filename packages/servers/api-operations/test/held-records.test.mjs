import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { inputOf as input } from "./support/plan-groups.mjs";
import { confirmedRun, settledRunner } from "./support/runs.mjs";

const signal = new AbortController().signal;
const corpus = planningCorpus();
const goal = { operations: ["fabric/98", "fabric/99"] };
const answers = {
  "g1/path_parameters:workspaceId": { set: "all" },
  "g1/list": { set: { where: { displayName: { contains: "Silver" } } } },
  "g2/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" },
  "g2/body:label": { value: "Reviewed" },
};
const plan = (given) => buildPlan(corpus, parsePlanRequest({ goal, answers: given }));
const step = (result, key) => result.steps.find((entry) => entry.key === key);

test("an input whose records an earlier goal read already selected is filled from that read, not read again", async () => {
  const result = await plan(answers);
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  assert.deepEqual(input(result, "g2/path_parameters:itemId").binding, { kind: "set", step: "g2/path_parameters:itemId", where: [] });
  const selection = step(result, "g2/path_parameters:itemId");
  assert.equal(selection.operation, "fabric/98");
  assert.equal(selection.held, "g1");
  assert.ok(selection.after.includes("g1"));
  assert.ok(!result.steps.some((entry) => entry.operation === "fabric/2"));
  assert.deepEqual(result.proposed.map((entry) => [entry.ref, entry.step]), [["g2/path_parameters:itemId", "g1"]]);
});

test("an input listed before the input its held records depend on is still filled from the earlier read", async () => {
  const base = planningCorpus();
  const reversed = {
    ...base,
    valueSource: (id) => {
      const entry = base.valueSource(id);
      if (id !== "fabric/99") return entry;
      return { ...entry, document: { ...entry.document, members: [...entry.document.members].reverse() } };
    },
  };
  const result = await buildPlan(reversed, parsePlanRequest({ goal, answers }));
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  assert.equal(step(result, "g2/path_parameters:itemId").held, "g1");
  assert.ok(!result.steps.some((entry) => entry.operation === "fabric/2"));
});

test("an answer for the input replaces the records the earlier read holds", async () => {
  const result = await plan({ ...answers, "g2/path_parameters:itemId": { set: { where: { displayName: { contains: "Silver" } } } } });
  assert.equal(step(result, "g2/path_parameters:itemId").operation, "fabric/2");
  assert.equal(step(result, "g2/path_parameters:itemId").held, undefined);
  assert.deepEqual(result.proposed, []);
});

test("records are not taken from an earlier read of other workspaces", async () => {
  const result = await plan({ ...answers, "g2/path_parameters:workspaceId": { match: { displayName: "ABC" } } });
  assert.ok(!result.steps.some((entry) => entry.held !== undefined));
  assert.ok(result.questions.some((question) => question.ref === "g2/path_parameters:itemId"));
});

test("records are not taken from an earlier read whose operation has more than one list, since the run keeps no records for it", async () => {
  const base = planningCorpus();
  const twoLists = {
    ...base,
    valueSource: (id) => {
      const entry = base.valueSource(id);
      if (id !== "fabric/98") return entry;
      const [first] = entry.document.lists;
      return { ...entry, document: { ...entry.document, lists: [first, { ...first, records: "response:other[]" }] } };
    },
  };
  const { "g1/list": _conditions, ...unfiltered } = answers;
  const result = await buildPlan(twoLists, parsePlanRequest({ goal, answers: unfiltered }));
  assert.ok(!result.steps.some((entry) => entry.held !== undefined));
  assert.ok(result.questions.some((question) => question.ref === "g2/path_parameters:itemId"));
});

test("with a one-time write in between, the first confirmation already shows the held records and the later write is confirmed with the value it returned", async (t) => {
  const tagged = { operations: ["fabric/98", "fabric/95", "fabric/96"] };
  const given = {
    "g1/path_parameters:workspaceId": { set: "all" },
    "g1/list": { set: { where: { displayName: { contains: "Silver" } } } },
    "g2/body:createTagsRequest": { value: [{ displayName: "Reviewed" }] },
    "g3/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" },
  };
  const handlers = {
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }] }),
    "fabric/98": () => completed({ value: [{ id: "w-silver", displayName: "West_Silver" }, { id: "w-bronze", displayName: "West_Bronze" }] }),
    "fabric/2": () => { throw new Error("the item list must not be read"); },
    "fabric/95": () => completed({ tags: [{ id: "tag-new", displayName: "Reviewed" }] }),
    "fabric/96": () => completed(null),
  };
  const invoker = fakeInvoker(listHandlers(handlers));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const made = await buildPlan(corpus, parsePlanRequest({ goal: tagged, answers: given }));
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  const first = await runner.handle({ goal: tagged, answers: given, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(first.status, "needs_confirmation");
  assert.deepEqual(first.confirmation.writes.map((write) => write.step), ["g2"]);
  assert.equal(first.confirmation.sets.find((set) => set.ref === "g3/path_parameters:itemId").count, 1);
  const second = await runner.handle({ run_id: first.run_id, confirm: first.confirmation.digest }, context, signal);
  assert.equal(second.status, "needs_confirmation");
  assert.deepEqual(second.confirmation.writes.map((write) => write.step), ["g3"]);
  const done = await runner.handle({ run_id: second.run_id, confirm: second.confirmation.digest }, context, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(invoker.sent.filter((call) => call.id === "fabric/96").map((call) => [call.values["path:itemId"], call.values["body:tags"]]), [["w-silver", ["tag-new"]]]);
});

test("a held item combined with the workspaces of its request's elements is confirmed as one request named by the item with those workspaces", async (t) => {
  const shortcuts = { operations: ["fabric/98", "fabric/14"] };
  const given = {
    "g1/path_parameters:workspaceId": { set: "all" },
    "g1/list": answers["g1/list"],
    "g2/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" },
    "g2/body:requests[].name": { value: "Shortcut" },
    "g2/body:requests[].target.workspaceId": { same_as: "g1/path_parameters:workspaceId" },
    "g2/relationship/g2/path_parameters:itemId/g2/body:requests[].target.workspaceId": { value: "all_combinations" },
  };
  const handlers = {
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }] }),
    "fabric/98": () => completed({ value: [{ id: "w-silver", displayName: "West_Silver" }] }),
    "fabric/2": () => { throw new Error("the item list must not be read"); },
    "fabric/14": () => completed(null),
  };
  const invoker = fakeInvoker(listHandlers(handlers));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const made = await buildPlan(corpus, parsePlanRequest({ goal: shortcuts, answers: given }));
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  const pending = await runner.handle({ goal: shortcuts, answers: given, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.equal(pending.confirmation.writes[0].requests, 1);
  assert.equal(pending.confirmation.separate_requests, undefined);
  assert.equal(pending.confirmation.skip_failures?.separate_requests, undefined);
  assert.equal(pending.confirmation.writes[0].shown[0].item, "West_Silver with West");
});

test("a lookup behind a held input takes a value from the same record as its own context input, so it is sent with the held item's id", async (t) => {
  const tables = { operations: ["fabric/98", "fabric/16"] };
  const given = {
    "g1/path_parameters:workspaceId": { set: "all" },
    "g1/list": answers["g1/list"],
    "g2/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" },
    "g2/query_parameters:schema": { match: { name: "dbo" } },
    "g2/body:name": { value: "Orders" },
  };
  const handlers = {
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }] }),
    "fabric/98": () => completed({ value: [{ id: "w-silver", displayName: "West_Silver" }] }),
    "fabric/2": () => { throw new Error("the item list must not be read"); },
    "fabric/15": () => completed({ schemas: [{ name: "dbo" }] }),
    "fabric/16": () => completed(null),
  };
  const invoker = fakeInvoker(listHandlers(handlers));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const made = await buildPlan(corpus, parsePlanRequest({ goal: tables, answers: given }));
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const pending = await runner.handle({ goal: tables, answers: given, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(invoker.sent.filter((call) => call.id === "fabric/15").map((call) => [call.values["path:itemId"], call.values["query:catalog"]]), [["w-silver", "w-silver"]]);
});

test("a lookup nested inside the lookup of a held item's input is resolved for each held record during the run", async (t) => {
  const tables = { operations: ["fabric/98", "fabric/28"] };
  const given = {
    "g1/path_parameters:workspaceId": { set: "all" },
    "g1/list": answers["g1/list"],
    "g2/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" },
    "g2/path_parameters:table": { match: { name: "orders" } },
    "g2/path_parameters:table/query_parameters:schema": { match: { name: "dbo" } },
  };
  const handlers = {
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }] }),
    "fabric/98": () => completed({ value: [{ id: "w-silver", displayName: "West_Silver" }] }),
    "fabric/2": () => { throw new Error("the item list must not be read"); },
    "fabric/15": () => completed({ schemas: [{ name: "dbo" }] }),
    "fabric/27": () => completed({ tables: [{ name: "orders" }] }),
    "fabric/28": () => completed(null),
  };
  const invoker = fakeInvoker(listHandlers(handlers));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const made = await buildPlan(corpus, parsePlanRequest({ goal: tables, answers: given }));
  assert.deepEqual(made.blocked, []);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  const pending = await runner.handle({ goal: tables, answers: given, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(invoker.sent.filter((call) => call.id === "fabric/15").map((call) => call.values["path:itemId"]), ["w-silver"]);
  assert.deepEqual(invoker.sent.filter((call) => call.id === "fabric/27").map((call) => [call.values["path:itemId"], call.values["query:schema"]]), [["w-silver", "dbo"]]);
});

test("a run writes to exactly the records the earlier read selected, in each workspace, without a second list read", async (t) => {
  const lakehouses = { west: [{ id: "w-silver", displayName: "West_Silver" }, { id: "w-bronze", displayName: "West_Bronze" }], east: [{ id: "e-silver", displayName: "East_Silver" }] };
  const handlers = {
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }] }),
    "fabric/98": (values) => completed({ value: lakehouses[values["path:workspaceId"]] }),
    "fabric/2": () => { throw new Error("the item list must not be read"); },
    "fabric/99": () => completed(null),
  };
  const invoker = fakeInvoker(listHandlers(handlers));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const made = await plan(answers);
  const result = await confirmedRun(runner, { goal, answers, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  assert.equal(invoker.sent.filter((call) => call.id === "fabric/98").length, 2);
  assert.deepEqual(invoker.sent.filter((call) => call.id === "fabric/99").map((call) => [call.values["path:workspaceId"], call.values["path:itemId"]]), [["west", "w-silver"], ["east", "e-silver"]]);
});
