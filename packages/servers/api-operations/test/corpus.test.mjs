import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApiOperationsRuntime } from "../dist/src/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRoot, corpusRuntime } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";

const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const ids = {
  abc: "aaaaaaaa-0000-4000-8000-000000000001",
  xyz: "aaaaaaaa-0000-4000-8000-000000000002",
  archive: "bbbbbbbb-0000-4000-8000-000000000001",
  sales: "cccccccc-0000-4000-8000-000000000001",
  costs: "cccccccc-0000-4000-8000-000000000002",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function stubFetch(calls, options = {}) {
  return async (url, init) => {
    if (init.method === "POST" && options.dropWrites) { calls.push({ method: init.method, path: new URL(url).pathname, dropped: true }); throw new TypeError("connection reset"); }
    const target = new URL(url);
    calls.push({ method: init.method, path: target.pathname, query: Object.fromEntries(target.searchParams), body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const path = target.pathname;
    if (init.method === "GET" && path === "/v1/workspaces" && !target.searchParams.has("continuationToken")) {
      return json({ value: [{ id: ids.xyz, displayName: "XYZ", type: "Workspace" }], continuationToken: "next", continuationUri: "https://api.fabric.microsoft.com/v1/workspaces?continuationToken=next" });
    }
    if (init.method === "GET" && path === "/v1/workspaces") return json({ value: [{ id: ids.abc, displayName: "ABC", type: "Workspace" }] });
    if (init.method === "GET" && path === `/v1/workspaces/${ids.abc}/folders`) return json({ value: [{ id: ids.archive, displayName: "Archive", workspaceId: ids.abc }] });
    if (init.method === "GET" && path === `/v1/workspaces/${ids.abc}/items`) {
      const all = [{ id: ids.sales, displayName: "Sales", type: "Report", workspaceId: ids.abc }, { id: ids.costs, displayName: "Costs", type: "Report", workspaceId: ids.abc }];
      return json({ value: all.filter((item) => target.searchParams.get("type") === null || item.type === target.searchParams.get("type")) });
    }
    if (init.method === "POST" && path === `/v1/workspaces/${ids.abc}/items/bulkMove`) return json({ value: [] });
    return json({ error: { code: "NotFound", message: path } }, 404);
  };
}

async function runtime(calls, options = {}) {
  const downloads = await mkdtemp(join(tmpdir(), "corpus-test-downloads-"));
  const api = await createApiOperationsRuntime({
    corpus_root: corpusRoot, downloads_root: downloads, invocation: async () => context,
    credentials: { acquire: async () => "test-token" }, fetch: stubFetch(calls, options),
    ...(options.runs_root === undefined ? {} : { runs_root: options.runs_root }),
  });
  const close = api.close.bind(api);
  return { ...api, close: async () => { await close(); await rm(downloads, { recursive: true, force: true }); } };
}

test("every live operation of the corpus loads its contract and its form", async (t) => {
  const api = await runtime([]);
  t.after(() => api.close());
  const signal = new AbortController().signal;
  const index = JSON.parse(await readFile(join(corpusRoot, "index.json"), "utf8")).ids;
  const refused = [];
  let loaded = 0;
  for (const [plane, entries] of Object.entries(index)) {
    for (const [id, entry] of Object.entries(entries)) {
      if (entry.retired !== undefined) continue;
      const form = await operationHandlers.operation_form(api, { id: `${plane}/${id}` }, signal);
      if (form.error === undefined) loaded += 1;
      else refused.push(`${plane}/${id} ${form.error.code}`);
    }
  }
  assert.deepEqual(refused, []);
  assert.ok(loaded > 0);
});

const moveGoal = { operations: ["fabric/347"], need: { said: "move every report in workspace ABC into the Archive folder" } };
const moveAnswers = {
  "g1/path_parameters:workspaceId": { from: "person", said: "workspace ABC", match: { displayName: "ABC" } },
  "g1/body:items": { from: "person", said: "every report", set: { where: { type: "report" } } },
  "g1/body:targetFolderId": { from: "person", said: "the Archive folder", match: { displayName: "Archive" } },
};
const moveValues = { "path:workspaceId": ids.abc, "body:targetFolderId": ids.archive, "body:items": [ids.sales, ids.costs] };

test("the corpus's value sources are read and shown with an operation's form", async (t) => {
  const calls = [];
  const api = await runtime(calls);
  t.after(() => api.close());
  assert.equal(api.sources.status, "available");
  const form = await operationHandlers.operation_form(api, { id: "fabric/347" });
  assert.equal(form.value_sources.status, "available");
  assert.ok(form.value_sources.members.some((member) => member.member === "body:items" && member.many !== undefined));
  assert.equal(calls.length, 0);
});

test("a planned bulk move reads every list through the executor, then writes once after confirmation", async (t) => {
  const calls = [];
  const api = await runtime(calls);
  t.after(() => api.close());
  const signal = new AbortController().signal;
  const goal = { operations: ["fabric/347"], need: { said: "move every report in workspace ABC into the Archive folder" } };
  const answers = {
    "g1/path_parameters:workspaceId": { from: "person", said: "workspace ABC", match: { displayName: "ABC" } },
    "g1/body:items": { from: "person", said: "every report", set: { where: { type: "report" } } },
    "g1/body:targetFolderId": { from: "person", said: "the Archive folder", match: { displayName: "Archive" } },
  };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true);
  assert.equal(calls.length, 0);
  const pending = await settledRun(api, { plan_sha256: plan.plan_sha256, goal, answers }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending));
  assert.deepEqual(calls.filter((call) => call.path === "/v1/workspaces").map((call) => call.query.continuationToken ?? null), [null, "next"]);
  assert.equal(calls.find((call) => call.path.endsWith("/items")).query.type, "Report");
  assert.equal(calls.filter((call) => call.method === "POST").length, 0);
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.name), ["Sales", "Costs"]);
  const done = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const posts = calls.filter((call) => call.method === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { targetFolderId: ids.archive, items: [ids.sales, ids.costs] });
});

test("the operation form leaves out the superseded value-directory instructions when value sources are available", async (t) => {
  const api = await runtime([]);
  t.after(() => api.close());
  const form = await operationHandlers.operation_form(api, { id: "fabric/347" });
  assert.equal(form.value_sources.status, "available");
  assert.equal(Object.hasOwn(form, "instructions"), false);
  const described = await operationHandlers.operation_describe(api, { id: "fabric/347" });
  assert.equal(Object.hasOwn(described.form, "instructions"), false);
});

test("a write with an uncertain outcome in a run is refused by a later run and by the single-operation path", async (t) => {
  const calls = [];
  const api = await runtime(calls, { dropWrites: true });
  t.after(() => api.close());
  const signal = new AbortController().signal;
  const plan = await operationHandlers.operation_plan(api, { goal: moveGoal, answers: moveAnswers });
  const pending = await settledRun(api, { plan_sha256: plan.plan_sha256, goal: moveGoal, answers: moveAnswers }, signal);
  const stopped = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "uncertain");
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  const again = await settledRun(api, { plan_sha256: plan.plan_sha256, goal: moveGoal, answers: moveAnswers }, signal);
  assert.equal(again.status, "stopped");
  assert.equal(again.stop.reason, "uncertain_earlier");
  const described = await operationHandlers.operation_describe(api, { id: "fabric/347" });
  const composed = await operationHandlers.operation_compose(api, { id: "fabric/347", operation_sha256: described.operation_sha256, input: moveValues }, signal);
  assert.equal(composed.error.code, "write_outcome_uncertain");
  assert.match(composed.error.message, /Read the current state/u);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
});

test("a write with an uncertain outcome on the single-operation path is refused by a later compose and by a run", async (t) => {
  const calls = [];
  const api = await runtime(calls, { dropWrites: true });
  t.after(() => api.close());
  const signal = new AbortController().signal;
  const described = await operationHandlers.operation_describe(api, { id: "fabric/347" });
  const first = await operationHandlers.operation_compose(api, { id: "fabric/347", operation_sha256: described.operation_sha256, input: moveValues }, signal);
  const second = await operationHandlers.operation_compose(api, { id: "fabric/347", operation_sha256: described.operation_sha256, input: moveValues }, signal);
  const sent = await operationHandlers.operation_send(api, { digest: first.digest }, signal);
  assert.equal(sent.error.code, "api_unavailable");
  assert.equal(sent.successful_write_response, false);
  const resent = await operationHandlers.operation_send(api, { digest: second.digest }, signal);
  assert.equal(resent.error.code, "write_outcome_uncertain");
  const third = await operationHandlers.operation_compose(api, { id: "fabric/347", operation_sha256: described.operation_sha256, input: moveValues }, signal);
  assert.equal(third.error.code, "write_outcome_uncertain");
  const plan = await operationHandlers.operation_plan(api, { goal: moveGoal, answers: moveAnswers });
  const run = await settledRun(api, { plan_sha256: plan.plan_sha256, goal: moveGoal, answers: moveAnswers }, signal);
  assert.equal(run.status, "stopped");
  assert.equal(run.stop.reason, "uncertain_earlier");
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
});

test("a run's folder holds its record, its reads and its progress, and no access token and no content of a write", async (t) => {
  const calls = [];
  const runs = await mkdtemp(join(tmpdir(), "corpus-test-runs-"));
  t.after(() => rm(runs, { recursive: true, force: true }));
  const api = await runtime(calls, { runs_root: runs });
  t.after(() => api.close());
  const signal = new AbortController().signal;
  const plan = await operationHandlers.operation_plan(api, { goal: moveGoal, answers: moveAnswers });
  const pending = await settledRun(api, { plan_sha256: plan.plan_sha256, goal: moveGoal, answers: moveAnswers }, signal);
  const done = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const folder = join(runs, done.run_id);
  const record = JSON.parse(await readFile(join(folder, "run.json"), "utf8"));
  assert.deepEqual([record.run_id, record.status, record.plan_sha256, record.goal.need.said], [done.run_id, "completed", plan.plan_sha256, moveGoal.need.said]);
  assert.ok((await readdir(join(folder, "reads"))).length > 0);
  const lines = (await readFile(join(folder, "progress.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const sending = lines.findIndex((line) => line.event === "sending");
  assert.ok(sending >= 0);
  assert.match(lines[sending].sha256, /^[a-f0-9]{64}$/u);
  assert.equal(lines[sending + 1].event, "settled");
  assert.equal(lines[sending + 1].result.outcome, "completed");
  const posted = JSON.stringify(calls.find((call) => call.method === "POST").body);
  for (const name of await readdir(folder, { recursive: true })) {
    const path = join(folder, name);
    if (!(await stat(path)).isFile()) continue;
    const content = await readFile(path, "utf8");
    assert.equal(content.includes("test-token"), false, name);
    assert.equal(content.includes(posted), false, name);
  }
});

test("a planned Fabric lookup follows every continuation to Sales on page 1,001", async (t) => {
  const pages = [];
  const itemReads = [];
  const api = await corpusRuntime(t, (url, init) => {
    assert.equal(init.method, "GET");
    const path = new URL(url);
    if (path.pathname === "/v1/workspaces") {
      const page = Number(path.searchParams.get("continuationToken") ?? 1);
      pages.push(page);
      if (page === 1001) return json({ value: [{ id: ids.abc, displayName: "Sales", type: "Workspace" }] });
      return json({ value: [], continuationToken: String(page + 1) });
    }
    assert.equal(path.pathname, `/v1/workspaces/${ids.abc}/items`);
    itemReads.push(path.pathname);
    return json({ value: [{ id: ids.sales, displayName: "Quarterly sales", type: "Report", workspaceId: ids.abc }] });
  });
  const goal = { operations: ["fabric/343"], need: { said: "List the items in Sales" } };
  const answers = { "g1/path_parameters:workspaceId": { from: "person", said: "Sales", match: { displayName: "Sales" } } };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true);
  const result = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, new AbortController().signal);
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  assert.deepEqual(pages, Array.from({ length: 1001 }, (_, index) => index + 1));
  assert.equal(itemReads.length, 1);
  assert.equal(result.result.total, 1);
});
