import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { rowsOf } from "./support/plan-groups.mjs";
import { fakeService } from "./support/service.mjs";
import { settledRun, settledRunner, writeRows } from "./support/runs.mjs";
import { createRunStarter } from "./support/plan-and-start.mjs";
import { createRunner } from "./support/runtime.mjs";
import { createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { documentOf } from "./fixtures/chains/catalog.mjs";

const stage = "power-bi/262";
const deploy = "power-bi/257";
const pipeline = guid(1);
const dataset = guid(11);
const report = guid(12);
const artifacts = {
  datasets: [{ artifactId: dataset, artifactDisplayName: "Sales" }],
  reports: [{ artifactId: report, artifactDisplayName: "Sales" }],
  dashboards: [], dataflows: [], datamarts: [],
};

function stageService(calls) {
  return fakeService(calls, { answer: (call, route) => route?.id === stage ? json(artifacts) : undefined });
}

test("two lists of one operation looked up in one run each give their own record, and the operation is read once", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, stageService(calls));
  const goal = { operations: [deploy] };
  const answers = {
    "g1/path_parameters:pipelineId": { id: pipeline },
    "g1/body:sourceStageOrder": { value: 0 },
    "g1/body:datasets[].sourceId": { each: [{ match: { artifactDisplayName: "Sales" } }] },
    "g1/body:reports[].sourceId": { each: [{ match: { artifactDisplayName: "Sales" } }] },
  };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify(plan).slice(0, 1500));
  const run = await settledRun(api, { goal, answers }, signal);
  assert.equal(run.status, "needs_confirmation", JSON.stringify(run).slice(0, 1500));
  const body = writeRows(run)[0].body;
  assert.deepEqual([body.datasets, body.reports], [[{ sourceId: dataset }], [{ sourceId: report }]]);
  assert.equal(calls.filter((call) => call.id === stage).length, 1);
});

const topology = "fabric/301";
const scan = "power-bi/63";
const startScan = "power-bi/61";
const lakehouse = guid(21);
const streamed = {
  sources: [{ id: guid(31), name: "sensors", type: "SampleData", status: "Running" }, { id: guid(32), name: "partner", type: "CustomEndpoint", status: "Running" }],
  destinations: [
    { id: guid(41), name: "snapshots", type: "Lakehouse", status: "Running", inputNodes: [], properties: { itemId: lakehouse } },
    { id: guid(42), name: "live", type: "Eventhouse", status: "Running", inputNodes: [], properties: { itemId: guid(22) } },
    { id: guid(43), name: "archive", type: "Lakehouse", status: "Running", inputNodes: [], properties: { itemId: lakehouse } },
  ],
  streams: [{ id: guid(51), name: "default", type: "DefaultStream", inputNodes: [] }],
  operators: [],
  compatibilityLevel: "1.0",
};
const several = liveOperations.filter((id) => (valueSourceOf(id).lists ?? []).length > 1);
const at = (records) => `g1/list:${records.slice("response:".length, -"[]".length)}`;
const others = (view) => Object.fromEntries(rowsOf(view.result.other_lists).map((row) => [row.ref, row.total]));

async function answeredBy(t, id, body, answers, extra = {}) {
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls, { answer: (call, route) => route?.id === id ? json(typeof body === "function" ? body(call) : body) : undefined }));
  const made = await answered(api, [id], { set: false, preset: answers });
  assert.equal(made.refusal, undefined, made.refusal?.message);
  const request = { goal: made.goal, answers: made.answers, ...extra };
  return { api, calls, request, run: await settledRun(api, request, signal) };
}

test("a filter returns its own list, counts the others, and keeps the fields that are not lists", async (t) => {
  const { run } = await answeredBy(t, topology, streamed, { "g1/list:destinations": { set: { where: { type: "Lakehouse" } } } });
  assert.equal(run.status, "completed", JSON.stringify(run).slice(0, 1500));
  const { "g1/list:destinations": found, ...rest } = run.result.lists;
  assert.deepEqual(rest, {});
  assert.deepEqual([found.total, found.records_read, found.records.map((record) => record.name)], [2, 3, ["snapshots", "archive"]]);
  assert.deepEqual(others(run), { "g1/list:operators": 0, "g1/list:sources": 2, "g1/list:streams": 1 });
  assert.deepEqual(run.result.fields, { compatibilityLevel: "1.0" });
});

test("filters on two lists hold for their own list only, and another list is read from the run without a new request", async (t) => {
  const { api, calls, run } = await answeredBy(t, topology, streamed, { "g1/list:destinations": { set: { where: { name: "live" } } }, "g1/list:sources": { set: { where: { type: "SampleData" } } } });
  assert.deepEqual(Object.fromEntries(Object.entries(run.result.lists).map(([key, list]) => [key, list.records.map((record) => record.name)])), { "g1/list:destinations": ["live"], "g1/list:sources": ["sensors"] });
  const page = await operationHandlers.operation_run(api, { run_id: run.run_id, read: { step: "g1/list:streams" } }, signal);
  assert.deepEqual([page.total, page.records.map((record) => record.name)], [1, ["default"]]);
  assert.equal(calls.filter((call) => call.id === topology).length, 1);
});

test("each of several lists takes a condition on its own records' ID", async (t) => {
  const { run } = await answeredBy(t, topology, streamed, { "g1/list:destinations": { set: { where: { id: guid(42) } } }, "g1/list:streams": { set: { where: { id: { any_of: [guid(51), guid(52)] } } } } });
  assert.deepEqual(Object.values(run.result.lists).map((list) => list.records.map((record) => record.name)), [["live"], ["default"]]);
});

test("a filter that meets nothing says which list held no match, for each list filtered", async (t) => {
  const none = { set: { where: { name: "Missing" } } };
  const { run } = await answeredBy(t, topology, streamed, { "g1/list:destinations": none, "g1/list:sources": none });
  assert.equal(run.status, "completed");
  for (const [name, held] of [["destinations", "snapshots"], ["sources", "sensors"]]) assert.ok(run.notes.some((note) => note.startsWith(`No records of ${name} in ${contractOf(topology).path} satisfy`) && note.includes(held)), JSON.stringify(run.notes));
});

test("a list the service leaves out is told apart from an empty one", async (t) => {
  const { sources: _sources, ...without } = streamed;
  const { run } = await answeredBy(t, topology, without, { "g1/list:destinations": { set: { where: { type: "Lakehouse" } } } });
  assert.deepEqual(others(run), { "g1/list:operators": 0, "g1/list:sources": null, "g1/list:streams": 1 });
  const asked = await answeredBy(t, topology, without, { "g1/list:sources": { set: { where: { type: "SampleData" } } } });
  assert.deepEqual([asked.run.status, asked.run.result.lists["g1/list:sources"]], ["completed", { total: null }]);
});

test("repeated over a set, a filter keeps only the items with a match or an answer it could not give, and names the other lists once", async (t) => {
  const bodies = { [guid(1)]: streamed, [guid(2)]: { ...streamed, destinations: [streamed.destinations[1]] } };
  const { run } = await answeredBy(t, topology, (call) => bodies[call.path.split("/").at(-2)], {
    "g1/path_parameters:workspaceId": { id: guid(9) }, "g1/path_parameters:eventstreamId": { set: "all" },
    "g1/list:destinations": { set: { where: { "properties.itemId": lakehouse } } },
  });
  assert.equal(run.status, "completed", JSON.stringify(run).slice(0, 1500));
  assert.deepEqual([run.item_count, run.items.rows.length], [2, 1], JSON.stringify(run).slice(0, 2500));
  assert.deepEqual([run.result.total, [...run.result.other_lists].sort()], [2, ["g1/list:operators", "g1/list:sources", "g1/list:streams"]]);
});

test("with no filter the whole response comes back", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  let read = 0;
  for (const id of several) {
    const made = await answered(api, [id], { set: false });
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    const run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    if (run.status !== "completed") continue;
    assert.equal(run.result.lists, undefined, id);
    for (const list of valueSourceOf(id).lists) assert.ok(JSON.stringify(run.result).includes(`"${list.records.slice("response:".length, -"[]".length).split(".").at(-1)}"`), `${id} ${list.records}`);
    read += 1;
  }
  assert.ok(read >= 3, String(read));
});

test("every read that returns several lists offers each by its own ref and returns the one asked for with the state of the rest", async (t) => {
  const api = await corpusRuntime(t, fakeService([], { settle: true }));
  const seen = { offered: 0, read: 0, first_page: 0, unconfirmed: 0 };
  assert.ok(several.length >= 10, String(several.length));
  for (const id of several) {
    const lists = valueSourceOf(id).lists;
    const refs = lists.map((list) => at(list.records));
    const bare = await operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: {} });
    const read = contractOf(id).method === "GET" || contractOf(id).effect === "read";
    assert.deepEqual(rowsOf(bare.read_conditions).map((row) => row.ref), read ? refs : [], id);
    if (!read) continue;
    seen.offered += 1;
    for (const row of rowsOf(bare.read_conditions)) assert.equal(bare.lists?.[row.list], undefined, `${id}: conditions of several lists are shown on request`);
    const shown = await operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: {}, lists: true });
    for (const row of rowsOf(shown.read_conditions)) assert.notEqual(shown.lists[row.list], undefined, `${id} ${row.list}`);
    for (const ref of refs) {
      const made = await answered(api, [id], { set: false, preset: { [ref]: { set: "all" } } });
      assert.equal(made.refusal, undefined, `${id} ${ref}: ${made.refusal?.message}`);
      if (!made.plan.runnable) continue;
      const run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
      if (run.error?.code === "id_not_confirmed") { seen.unconfirmed += 1; continue; }
      assert.equal(run.status, "completed", `${id} ${ref}: ${JSON.stringify(run).slice(0, 600)}`);
      assert.deepEqual([Object.keys(run.result.lists), Object.keys(others(run)).sort()], [[ref], refs.filter((other) => other !== ref).sort()], id);
      seen.read += 1;
      if (run.result.lists[ref].first_page_only) seen.first_page += 1;
    }
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.read >= 20, JSON.stringify(seen));
});

test("a pipeline stage takes a filter on one of its lists of the same shape", async (t) => {
  const stages = { [guid(1)]: artifacts };
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls, { answer: (call, route) => route?.id === stage ? json(stages[guid(1)]) : route?.id === "power-bi/261" ? json({ value: [{ order: 0, workspaceName: "Development" }, { order: 1, workspaceName: "Test" }] }) : undefined }));
  const goal = { operations: [stage] };
  const answers = { "g1/path_parameters:pipelineId": { id: pipeline }, "g1/path_parameters:stageOrder": { match: { workspaceName: "Development" } }, "g1/list:reports": { set: { where: { artifactDisplayName: "Sales" } } } };
  const run = await settledRun(api, { goal, answers }, signal);
  assert.equal(run.status, "completed", JSON.stringify(run).slice(0, 1500));
  assert.deepEqual(run.result.lists["g1/list:reports"].records.map((record) => record.artifactId), [report]);
  assert.deepEqual(others(run), { "g1/list:dashboards": 0, "g1/list:dataflows": 0, "g1/list:datamarts": 0, "g1/list:datasets": 1 });
});

test("a scan result read in the plan that starts its scan takes a filter", async (t) => {
  const body = { workspaces: [{ id: guid(61), name: "Sales" }, { id: guid(62), name: "Finance" }], datasourceInstances: [{ datasourceId: guid(63) }] };
  const api = await corpusRuntime(t, fakeService([], { settle: true, answer: (call, route) => route?.id === scan ? json(body) : route?.id === startScan ? json({ id: guid(64), createdDateTime: "2026-01-01T00:00:00Z", status: "NotStarted" }, 202) : undefined }));
  const made = await answered(api, [startScan, scan], { set: false, preset: { "g2/list:workspaces": { set: { where: { name: "Finance" } } } } });
  const asked = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
  const run = await settledRun(api, { run_id: asked.run_id, confirm: asked.confirmation.digest }, signal);
  assert.equal(run.status, "completed", JSON.stringify(run).slice(0, 1500));
  const page = await operationHandlers.operation_run(api, { run_id: run.run_id, read: { step: "g2/list:workspaces" } }, signal);
  assert.deepEqual([page.total, page.records.map((record) => record.name)], [1, ["Finance"]]);
  const other = await operationHandlers.operation_run(api, { run_id: run.run_id, read: { step: "g2/list:misconfiguredDatasourceInstances" } }, signal);
  assert.equal(other.total, null);
});

test("a result that is waited for takes its filter once the work has finished", async () => {
  const file = "power-bi/34";
  const listed = (name) => ({ records: `response:${name}[]`, scope: "caller", paging: { by: "none" }, show: [`response:${name}[].name`], key: null, name: `response:${name}[].name`, match_on: [`response:${name}[].name`], conditions: [{ member: `response:${name}[].name`, compare: "value", applied: "after-reading" }] });
  const corpus = planningCorpus({ documents: { [file]: { ...documentOf(file), lists: [listed("pages"), listed("visuals")] } } });
  let polls = 0;
  const invoker = fakeInvoker({
    ...listHandlers(),
    "power-bi/32": () => ({ status: "accepted", sent: true, http_status: 202, body: { id: "ex-1" } }),
    "power-bi/33": () => completed({ status: (polls += 1) < 2 ? "Running" : "Succeeded" }),
    [file]: () => completed({ pages: [{ name: "One" }, { name: "Two" }], visuals: [{ name: "Bar" }] }),
  });
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {}, wait: async () => {} }));
  const start = createRunStarter(corpus, runner, context, signal);
  const group = { match: { name: "ABC" } };
  let run = await start({ operations: ["power-bi/32", file] }, {
    "g1/path_parameters:groupId": group, "g1/path_parameters:reportId": { id: "r-1" }, "g1/body:format": { value: "PDF" },
    "g2/path_parameters:groupId": { same_as: "g1/path_parameters:groupId" }, "g2/path_parameters:reportId": { same_as: "g1/path_parameters:reportId" },
    "g2/list:pages": { set: { where: { name: "Two" } } },
  });
  assert.equal(run.status, "needs_confirmation", JSON.stringify(run).slice(0, 1500));
  run = await runner.handle({ run_id: run.run_id, confirm: run.confirmation.digest }, context, signal);
  const page = await runner.handle({ run_id: run.run_id, read: { step: "g2/list:pages" } }, context, signal);
  assert.deepEqual([run.status, page.records, polls], ["completed", [{ name: "Two" }], 2], JSON.stringify(run).slice(0, 1500));
});
