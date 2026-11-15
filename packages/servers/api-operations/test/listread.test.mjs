import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, planningCorpus } from "./fixtures/chains.mjs";

const signal = new AbortController().signal;
const runLimits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));

function setup(handlers) {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(handlers);
  const sleeps = [];
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async (milliseconds) => { sleeps.push(milliseconds); } });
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

test("a page Microsoft throttled and the executor waited for is reported per wait, and the list counts the pages it read", async () => {
  const { invoker, start, sleeps } = setup({
    "fabric/91": () => completed({ itemEntities: items }, { pages: 7, throttle_waits: [{ page: 4, wait_ms: 6000 }, { page: 4, wait_ms: 6000 }] }),
    "fabric/92": access,
  });
  const result = await start(request, created);
  assert.equal(result.status, "completed");
  assert.deepEqual(sleeps, []);
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/91").length, 1);
  assert.ok(result.notes.includes("Paused for throttling: fabric/91 refused page 4 with HTTP 429 (wait 1); that page was read again after 6000 ms, keeping the pages already read."));
  assert.ok(result.notes.includes("Paused for throttling: fabric/91 refused page 4 with HTTP 429 (wait 2); that page was read again after 6000 ms, keeping the pages already read."));
  const step = result.steps.find((entry) => entry.step === "g1/path_parameters:itemId");
  assert.equal(step.pages_read, 7);
  assert.equal(step.list_complete, true);
});

test("a list Microsoft still throttles pauses the run with a readable cause, and continuing reads it", async () => {
  let blockedNow = true;
  const { invoker, start, call, sleeps } = setup({
    "fabric/91": () => blockedNow
      ? cut({ reason: "page_refused", pages: 3, throttled: true, retry_after_ms: 6000, page_error: { http_status: 429, error_code: "RequestBlocked", error_message: "Request is blocked by the upstream service until: 11/15/2026 10:28:52 PM (UTC)" } })
      : completed({ itemEntities: items }, { pages: 7 }),
    "fabric/92": access,
  });
  const result = await start(request, created);
  assert.equal(result.status, "paused");
  assert.equal(result.stop.reason, "paused");
  assert.equal(result.stop.detail, "Microsoft is throttling reads of fabric/91: it answered HTTP 429, code RequestBlocked: Request is blocked by the upstream service until: 11/15/2026 10:28:52 PM (UTC). 3 pages and 1 records had been read, so nothing was concluded and nothing was sent. The run is paused, not ended: continue it (operation_run with its run_id and continue: true) after the 6000 ms Microsoft asked for, and the list is read again from the start.");
  assert.deepEqual(result.stop.facts, { operation: "fabric/91", http_status: 429, error_code: "RequestBlocked", message: "Request is blocked by the upstream service until: 11/15/2026 10:28:52 PM (UTC)", pages_read: 3, records_read: 1, retry_after_ms: 6000, resumable: true });
  assert.deepEqual(sleeps, []);
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/92").length, 0);
  blockedNow = false;
  const resumed = await call({ run_id: result.run_id, continue: true });
  assert.equal(resumed.status, "completed");
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/92").length, 2);
});

test("a first page throttled is waited for and every wait is noted, and a wait longer than allowed pauses at once", async () => {
  const throttled = (retry) => ({ status: "throttled", sent: true, http_status: 429, retry_after_ms: retry, error: { http_status: 429, error_code: "TooManyRequests" } });
  const twice = setup({ "fabric/91": (_values, count) => count <= 2 ? throttled(5000) : completed({ itemEntities: items }), "fabric/92": access });
  const done = await twice.start(request, created);
  assert.equal(done.status, "completed");
  assert.deepEqual(twice.sleeps, [5000, 5000]);
  assert.ok(done.notes.includes(`Paused for throttling: fabric/91 answered HTTP 429; attempt 2 of ${runLimits.throttle_max_retries + 1} follows after the 5000 ms Microsoft asked for.`));
  assert.ok(done.notes.includes(`Paused for throttling: fabric/91 answered HTTP 429; attempt 3 of ${runLimits.throttle_max_retries + 1} follows after the 5000 ms Microsoft asked for.`));
  const long = setup({ "fabric/91": () => throttled(runLimits.throttle_max_wait_ms + 1000), "fabric/92": access });
  const paused = await long.start(request, created);
  assert.equal(paused.status, "paused");
  assert.equal(paused.stop.facts.resumable, true);
  assert.equal(paused.stop.facts.retry_after_ms, runLimits.throttle_max_wait_ms + 1000);
  assert.deepEqual(long.sleeps, []);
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
