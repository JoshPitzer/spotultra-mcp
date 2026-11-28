import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { settledRunner } from "./support/runs.mjs";

const signal = new AbortController().signal;
const runLimits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));

function setup(handlers) {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(handlers);
  const sleeps = [];
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), sleep: async (milliseconds) => { sleeps.push(milliseconds); } }));
  async function start(goal, answers) {
    const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    return runner.handle({ plan_sha256: plan.plan_sha256, goal, answers }, context, signal);
  }
  const call = (request) => runner.handle(request, context, signal);
  return { invoker, start, call, sleeps };
}

function goal(operations, need) {
  return { operations, need: { said: need } };
}

const items = [
  { id: "it-1", name: "Lake 1", workspaceId: "ws-sales", creatorPrincipal: { displayName: "Kelly" } },
  { id: "it-2", name: "Pipe", workspaceId: "ws-sales", creatorPrincipal: { displayName: "Josh" } },
  { id: "it-3", name: "Lake 2", workspaceId: "ws-finance", creatorPrincipal: { displayName: "Kelly" } },
];
const created = { "g1/path_parameters:itemId": { from: "person", said: "every item Kelly created", set: { where: { "creatorPrincipal.displayName": "Kelly" } } } };
const request = goal(["fabric/92"], "who can access every item Kelly created");
const access = (values) => completed({ value: [{ principal: `${values["path:workspaceId"]}/${values["path:itemId"]}` }] });

function cut(stop) {
  return { status: "in_progress", sent: true, http_status: 200, body: { itemEntities: items.slice(0, 1) }, complete: false, read_stop: stop };
}

test("a list read the service still throttles without saying how long to wait stops as a failed read, and nothing is sent", async () => {
  const { invoker, start, sleeps } = setup({ "fabric/91": () => ({ status: "throttled", sent: true, http_status: 429, error: { http_status: 429, error_code: "TooManyRequests" } }), "fabric/92": access });
  const result = await start(request, created);
  assert.equal(result.status, "stopped");
  assert.equal(result.stop.reason, "throttled");
  assert.equal(result.stop.facts.resumable, false);
  assert.deepEqual(sleeps, []);
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/92").length, 0);
});

test("a read Microsoft refuses stops with readable text and the facts, not an escaped document", async () => {
  const { start } = setup({ "fabric/91": () => ({ status: "failed", sent: true, http_status: 403, error: { http_status: 403, error_code: "InsufficientPrivileges", error_message: "The caller is not a Fabric administrator." } }), "fabric/92": access });
  const result = await start(request, created);
  assert.equal(result.status, "stopped");
  assert.equal(result.stop.reason, "failed");
  assert.equal(result.stop.detail, "Reading fabric/91 failed: HTTP 403, code InsufficientPrivileges: The caller is not a Fabric administrator.");
  assert.equal(result.stop.facts.resumable, false);
});

test("a list cut short by a read limit says which limit, and is not read again", async () => {
  const { invoker, start, sleeps } = setup({ "fabric/91": () => cut({ reason: "max_items", pages: 5, throttled: false }), "fabric/92": access });
  const result = await start(request, created);
  assert.equal(result.stop.reason, "list_incomplete");
  assert.match(result.stop.detail, /^The list \/v1\/admin\/items was not read to its end: the limit on records one read may return was reached\. 5 pages and 1 records were read/u);
  assert.equal(result.stop.facts.resumable, false);
  assert.equal(result.stop.facts.pages_read, 5);
  assert.deepEqual(sleeps, []);
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/91").length, 1);
});

test("a record a list returns twice is selected and written once, and the run says so", async () => {
  const parameters = [
    { name: "ServerName", currentValue: "dev-sql01" },
    { name: "ReportServer", currentValue: "dev-sql01" },
    { name: "ServerName", currentValue: "dev-sql01" },
    { name: "DatabaseName", currentValue: "SalesDB" },
  ];
  const said = "change every parameter that's set to dev-sql01 to prod-sql01";
  const { invoker, start, call } = setup({ "power-bi/80": () => completed({ value: parameters }), "power-bi/81": () => completed(null) });
  const result = await start(goal(["power-bi/81"], said), {
    "g1/body:updateDetails[].name": { from: "person", said, set: { where: { currentValue: "dev-sql01" } } },
    "g1/body:updateDetails[].newValue": { from: "person", said, value: "prod-sql01" },
  });
  assert.equal(result.status, "needs_confirmation");
  assert.equal(result.confirmation.set.count, 2);
  assert.deepEqual(result.confirmation.writes[0].shown[0].body, { "body:updateDetails": [{ name: "ServerName", newValue: "prod-sql01" }, { name: "ReportServer", newValue: "prod-sql01" }] });
  const step = result.steps.find((entry) => entry.step === "g1/body:updateDetails[].name");
  assert.equal(step.duplicates_dropped, 1);
  assert.equal(step.records_read, 3);
  assert.ok(result.notes.some((note) => note === "The list /v1.0/myorg/parameters returned 1 records more than once (same ID); each is used once."));
  await call({ run_id: result.run_id, confirm: result.confirmation.digest });
  assert.equal(invoker.sent.filter((entry) => entry.id === "power-bi/81").length, 1);
});

test("an offset lookup finds Sales on page 1,001 and reads its reports", async () => {
  const groups = Array.from({ length: 2001 }, (_, index) => ({ id: String(index), name: index === 2000 ? "Sales" : `Workspace ${index}` }));
  const offsets = [];
  const { start, invoker } = setup(listHandlers({
    "power-bi/13": (values) => {
      const skip = values["query:$skip"];
      offsets.push(skip);
      return completed({ value: groups.slice(skip, skip + values["query:$top"]) });
    },
    "power-bi/11": () => completed({ value: [{ id: "q4", name: "Quarterly sales" }] }),
  }));
  const result = await start(goal(["power-bi/11"], "List the reports in Sales"), {
    "g1/path_parameters:groupId": { from: "person", said: "Sales", match: { name: "Sales" } },
  });
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  assert.deepEqual(offsets, Array.from({ length: 1001 }, (_, index) => 2 * index));
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/11").map((entry) => entry.values["path:groupId"]), ["2000"]);
  assert.equal(result.result.total, 1);
});
