import assert from "node:assert/strict";
import test from "node:test";
import { corpusRuntime, json, readCorpusJson, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, guid, liveOperations } from "./support/generate.mjs";
import { itemRows, settledRun } from "./support/runs.mjs";
import { answerBody, fakeService, routeFor } from "./support/service.mjs";

const runs = liveOperations.flatMap((consumer) => readCorpusJson(consumer, "operation-contract", "operation-contract-value-source.json").members.flatMap((entry) =>
  (entry.source?.handed_over_by ?? []).filter((handed) => handed.returns === "header:Location" && (handed.unbound ?? []).length === 0).map((handed) => ({ producer: handed.operation, consumer, member: entry.member }))));

const followed = contractOf("fabric/368");
const instance = (index) => `ffffffff-0000-4000-8000-00000000000${index}`;
const instancePath = /\/items\/([^/]+)\/jobs\/instances\/([^/]+)$/u;
const typedPath = /\/([^/]+)\/jobs\/[^/]+\/instances\/([^/]+)$/u;
const refreshPath = /\/refreshes\/([^/]+)$/u;
const startPath = /\/(?:instances|refreshes)$/u;
const redirectHost = "wabi-us-east2-b-primary-redirect.analysis.windows.net";
const tables = { data: [{ name: "orders", type: "Managed", location: "abfss://orders", format: "delta" }] };
const named = { "fabric/420": { "g1/body:executionData.tableName": { id: "orders" } } };

const isRefresh = (id) => contractOf(id).refresh !== undefined;
const isStart = (call) => call.startsWith("POST") && startPath.test(call);
const isStatusRead = (call) => instancePath.test(call) || refreshPath.test(call);

function presetsOf(producer) {
  return isRefresh(producer) ? [{ "g1/body:type": { value: "Full" } }, { "g1/body:notifyOption": { value: "NoNotification" } }, {}] : [named[producer] ?? {}];
}

function refreshStart(path, body, id) {
  const enhanced = Object.keys(JSON.parse(body ?? "{}")).some((name) => name !== "notifyOption");
  return json(undefined, 202, { requestid: id, ...(enhanced ? { location: `https://${redirectHost}${path}/${id}`, "x-ms-request-id": id } : {}) });
}

function jobBody([, itemId, id], status) {
  return { ...answerBody(followed, 200), id, itemId, status };
}

function jobService(calls, { status = () => "Completed", read = () => undefined, answer = () => undefined } = {}) {
  const service = fakeService();
  let started = 0;
  return async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(`${init.method} ${path}`);
    const given = answer(path, init);
    if (given !== undefined) return given;
    if (init.method === "POST" && path.endsWith("/instances")) {
      const [, version, workspaces, workspace, , item] = path.split("/");
      started += 1;
      return json(undefined, 202, { location: `https://${followed.host}/${version}/${workspaces}/${workspace}/items/${item}/jobs/instances/${instance(started)}`, "retry-after": "1" });
    }
    if (init.method === "POST" && path.endsWith("/refreshes")) {
      started += 1;
      return refreshStart(path, init.body, instance(started));
    }
    const refresh = init.method === "GET" ? refreshPath.exec(path) : null;
    if (refresh !== null) return json({ ...answerBody(routeFor(init.method, url).contract, 200), status: status(refresh[1]) }, 200, { requestid: guid(8) });
    const job = init.method === "GET" ? instancePath.exec(path) : null;
    const typed = init.method === "GET" ? typedPath.exec(path) : null;
    if (typed !== null) return json(jobBody(typed, "Completed"));
    if (init.method === "GET" && path.endsWith("/tables")) return json(tables);
    if (job === null) return service(url, init);
    read(job[2]);
    return json(jobBody(job, status(job[2])));
  };
}

async function confirmed(api, request) {
  let view = await settledRun(api, request, signal);
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.error ?? view.questions));
  while (view.status === "needs_confirmation") view = await settledRun(api, { run_id: view.run_id, confirm: view.confirmation.digest }, signal);
  return view;
}

function requestOf(id, values) {
  const contract = contractOf(id);
  return `${contract.method} ${contract.path.replace(/\{([^}]+)\}/gu, (_whole, name) => values[name] ?? guid(1))}`;
}

test("the run a job or refresh start began is handed to the next step once it has ended, for every start and next step the corpus links by the Location header", async (t) => {
  assert.ok(new Set(runs.map((entry) => entry.producer)).size >= 11, JSON.stringify(runs));
  for (const { producer, consumer, member, preset } of runs.flatMap((entry) => presetsOf(entry.producer).map((preset) => ({ ...entry, preset })))) {
    const calls = [];
    const api = await corpusRuntime(t, jobService(calls));
    const { goal, answers, plan } = await answered(api, [producer, consumer], { set: false, preset });
    assert.equal(plan.runnable, true, `${producer} ${consumer}: ${JSON.stringify(plan.questions)}`);
    calls.length = 0;
    const done = await confirmed(api, { goal, answers });
    const pair = `${producer} ${JSON.stringify(preset)} then ${consumer}`;
    assert.equal(done.status, "completed", `${pair}: ${JSON.stringify(done.error)}`);
    const ended = calls.findIndex(isStatusRead);
    assert.deepEqual(calls.slice(ended + 1), [requestOf(consumer, { [member.slice(member.indexOf(":") + 1)]: instance(1) })], `${pair}: ${calls.join(", ")}`);
    assert.equal(calls.filter(isStart).length, 1, pair);
  }
});

test("the run is still handed over when following the job was interrupted and the run is continued", async (t) => {
  const calls = [];
  let reads = 0;
  const api = await corpusRuntime(t, jobService(calls, { read() { reads += 1; if (reads === 2) throw new TypeError("fetch failed"); }, status: () => reads === 1 ? "InProgress" : "Completed" }));
  const { goal, answers } = await answered(api, ["fabric/515", "fabric/514"], { set: false });
  const paused = await confirmed(api, { goal, answers });
  assert.equal(paused.status, "paused", JSON.stringify(paused.error));
  const done = await settledRun(api, { run_id: paused.run_id, continue: true }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.ok(calls.includes(requestOf("fabric/514", { jobInstanceId: instance(1) })), calls.join(", "));
  assert.equal(calls.filter((call) => call.endsWith("/instances") && call.startsWith("POST")).length, 1);
});

test("each record of a set hands its own run to its own next step", async (t) => {
  const notebooks = [{ id: guid(1), displayName: "First" }, { id: guid(2), displayName: "Second" }];
  const calls = [];
  const api = await corpusRuntime(t, jobService(calls, { answer: (path, init) => init.method === "GET" && path.endsWith("/notebooks") ? json({ value: notebooks }) : undefined }));
  const { goal, answers } = await answered(api, ["fabric/515", "fabric/514"], { preset: { "g1/path_parameters:notebookId": { set: "all" } } });
  const done = await confirmed(api, { goal, answers });
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.equal(itemRows(done).length, 2);
  for (const [index, notebook] of notebooks.entries()) assert.ok(calls.includes(requestOf("fabric/514", { notebookId: notebook.id, jobInstanceId: instance(index + 1) })), calls.join(", "));
});

test("each record of a set still hands over its own run when following each job was interrupted", async (t) => {
  const notebooks = [{ id: guid(1), displayName: "First" }, { id: guid(2), displayName: "Second" }];
  const calls = [];
  const reads = new Map();
  const api = await corpusRuntime(t, jobService(calls, {
    answer: (path, init) => init.method === "GET" && path.endsWith("/notebooks") ? json({ value: notebooks }) : undefined,
    read(id) { reads.set(id, (reads.get(id) ?? 0) + 1); if (reads.get(id) === 2) throw new TypeError("fetch failed"); },
    status: (id) => reads.get(id) === 1 ? "InProgress" : "Completed",
  }));
  const { goal, answers } = await answered(api, ["fabric/515", "fabric/514"], { preset: { "g1/path_parameters:notebookId": { set: "all" } } });
  const done = await confirmed(api, { goal, answers });
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual([...reads.entries()], [[instance(1), 3], [instance(2), 3]]);
  assert.deepEqual(calls.filter((call) => typedPath.test(call)), notebooks.map((notebook, index) => requestOf("fabric/514", { notebookId: notebook.id, jobInstanceId: instance(index + 1) })));
  assert.equal(calls.filter((call) => call.startsWith("POST") && call.endsWith("/instances")).length, 2);
});

test("a job that failed or was cancelled hands nothing over and sends no next step", async (t) => {
  for (const status of ["Failed", "Cancelled"]) {
    const calls = [];
    const api = await corpusRuntime(t, jobService(calls, { status: () => status }));
    const { goal, answers } = await answered(api, ["fabric/515", "fabric/514"], { set: false });
    const ended = await confirmed(api, { goal, answers });
    assert.equal(ended.status, "failed", JSON.stringify(ended.error));
    assert.equal(calls.some((call) => call.includes("/jobs/execute/instances/")), false, calls.join(", "));
  }
});

test("a start whose address names no single run ends with the start and sends no next step", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, jobService(calls, { answer: (path, init) => init.method === "POST" ? json(undefined, 202, { location: `https://${followed.host}${path.slice(0, path.indexOf("/jobs/"))}/jobs/instances?jobType=DefaultJob` }) : undefined }));
  const { goal, answers } = await answered(api, ["fabric/370", "fabric/368"], { set: false });
  await confirmed(api, { goal, answers });
  assert.equal(calls.some((call) => instancePath.test(call)), false, calls.join(", "));
  assert.equal(calls.filter((call) => call.startsWith("POST")).length, 1);
});

test("a plain refresh that failed hands nothing over and one interrupted while followed hands over its own ID when continued", async (t) => {
  const pair = ["power-bi/184", "power-bi/186"];
  const failedCalls = [];
  const failing = await corpusRuntime(t, jobService(failedCalls, { status: () => "Failed" }));
  const request = await answered(failing, pair, { set: false });
  const ended = await confirmed(failing, { goal: request.goal, answers: request.answers });
  assert.equal(ended.status, "failed", JSON.stringify(ended.error));
  assert.equal(failedCalls.filter(isStatusRead).length, 1, failedCalls.join(", "));

  const calls = [];
  let lost = false;
  const api = await corpusRuntime(t, jobService(calls, { answer(path, init) { if (init.method === "GET" && refreshPath.test(path) && !lost) { lost = true; throw new TypeError("fetch failed"); } return undefined; } }));
  const { goal, answers } = await answered(api, pair, { set: false });
  const paused = await confirmed(api, { goal, answers });
  assert.equal(paused.status, "paused", JSON.stringify(paused.error));
  const done = await settledRun(api, { run_id: paused.run_id, continue: true }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.equal(calls.at(-1), requestOf("power-bi/186", { refreshId: instance(1) }));
  assert.equal(calls.filter(isStart).length, 1);
});

test("a refresh whose reply names no refresh hands nothing over and sends no next step", async (t) => {
  const refreshes = runs.filter((entry) => isRefresh(entry.producer));
  assert.ok(refreshes.length > 0, JSON.stringify(runs));
  for (const { producer, consumer } of refreshes) {
    const calls = [];
    const api = await corpusRuntime(t, jobService(calls, { answer: (_path, init) => init.method === "POST" ? json(undefined, 202) : undefined }));
    const { goal, answers } = await answered(api, [producer, consumer], { set: false });
    const ended = await confirmed(api, { goal, answers });
    assert.equal(ended.status, "stopped", JSON.stringify(ended));
    assert.equal(ended.error.code, "steps_after_accepted");
    assert.equal(calls.some(isStatusRead), false, calls.join(", "));
    assert.equal(calls.filter(isStart).length, 1);
  }
});
