import { createAcceptedReads } from "../dist/src/composition/accepted.js";
import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { corpusRoot, corpusRuntime, json, signal } from "./support/corpus.mjs";
import { itemRows, settledRun, writeRows } from "./support/runs.mjs";

const workspace = "aaaaaaaa-0000-4000-8000-000000000001";
const item = "bbbbbbbb-0000-4000-8000-000000000001";
const capacity = "cccccccc-0000-4000-8000-000000000001";
const datasets = [{ id: "dddddddd-0000-4000-8000-000000000001", name: "Sales" }, { id: "dddddddd-0000-4000-8000-000000000002", name: "Costs" }];

const refreshTracked = JSON.parse(readFileSync(join(corpusRoot, "power-bi/111/operation-contract/operation-contract.json"), "utf8")).response.variants.some((variant) => variant.lifecycle.kind === "accepted_with_reconciliation_read");

async function send(api, id, input, wait) {
  return operationHandlers.operation_call(api, { id, input, ...(wait === undefined ? {} : { wait_for_completion: wait }) }, signal);
}

test("an accepted answer shows the headers its contract declares, through the real executor, and names a declared header that was not sent", async (t) => {
  const answers = [{ requestid: "eeeeeeee-0000-4000-8000-000000000009", "x-ms-request-id": "eeeeeeee-0000-4000-8000-000000000009", location: `https://api.powerbi.com/v1.0/myorg/datasets/${datasets[0].id}/refreshes/eeeeeeee-0000-4000-8000-000000000009` }, { "x-request-id": "not-declared" }];
  const api = await corpusRuntime(t, async () => json(undefined, 202, answers.shift()));
  const enhanced = await send(api, "power-bi/111", { "path:datasetId": datasets[0].id, "body:type": "Full" }, false);
  if (refreshTracked) assert.deepEqual([enhanced.outcome, enhanced.stop_reason, typeof enhanced.resume_token], ["in_progress", "accepted_deferred", "string"]);
  else assert.deepEqual([enhanced.outcome, enhanced.response.headers["x-ms-request-id"]], ["accepted_untrackable", "eeeeeeee-0000-4000-8000-000000000009"]);
  const plain = await send(api, "power-bi/111", { "path:datasetId": datasets[1].id });
  assert.deepEqual([plain.outcome, plain.stop_reason], ["accepted_untrackable", refreshTracked ? "accepted_handle_missing" : "accepted_untrackable"]);
  assert.equal(plain.response.headers, undefined);
  assert.deepEqual(plain.response.headers_not_sent, ["location", "requestid", "x-ms-request-id"]);
  assert.equal(JSON.stringify(plain).includes("not-declared"), false);
});

test("an accepted answer whose contract declares no header shows none and names none", async (t) => {
  const api = await corpusRuntime(t, async () => json(undefined, 202, { "x-ms-request-id": "undeclared" }));
  const reply = await send(api, "fabric/153", { "path:workspaceId": workspace, "body:capacityId": capacity });
  assert.equal(reply.outcome, "accepted_untrackable");
  assert.equal(reply.http_status, 202);
  assert.equal(reply.response.headers, undefined);
  assert.equal(reply.response.headers_not_sent, undefined);
});

test("an answer accepted through a reconciliation read that cannot be followed is projected the same way", async (t) => {
  const api = await corpusRuntime(t, async () => json(undefined, 202, { location: `https://api.fabric.microsoft.com/v1/workspaces/${workspace}/items/${item}/jobs/instances?jobType=DefaultJob` }));
  const reply = await send(api, "fabric/370", { "path:workspaceId": workspace, "path:itemId": item, "path:jobType": "DefaultJob" });
  assert.equal(reply.outcome, "accepted_untrackable", JSON.stringify(reply));
  assert.equal(reply.stop_reason, "location_untrackable");
  assert.ok(reply.response !== undefined);
});

test("a run over a set of accepted writes shows each record's declared headers, through the real executor", async (t) => {
  let sent = 0;
  const api = await corpusRuntime(t, async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === "GET" && path === "/v1.0/myorg/datasets") return json({ value: datasets });
    if (init.method === "POST" && path.endsWith("/refreshes")) { sent += 1; return json(undefined, 202, sent === 1 ? { "x-ms-request-id": "eeeeeeee-0000-4000-8000-00000000000a" } : { location: `https://api.powerbi.com${path}/ffffffff-0000-4000-8000-00000000000b` }); }
    return json({ error: { code: "NotFound" } }, 404);
  });
  const request = { goal: { operations: ["power-bi/111"] }, answers: { "g1/path_parameters:datasetId": { set: "all" } } };
  const plan = await operationHandlers.operation_plan(api, request);
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
  const pending = await settledRun(api, { ...request }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.deepEqual(pending.confirmation.starts_work, refreshTracked ? undefined : ["g1"]);
  const done = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.equal(sent, 2);
  const acceptedReads = createAcceptedReads(api.catalog, api.planning.operation);
  const located = acceptedReads.readAt(`https://api.powerbi.com/v1.0/myorg/datasets/${datasets[1].id}/refreshes/ffffffff-0000-4000-8000-00000000000b`);
  const items = itemRows(done);
  assert.match(items[1].notes[0], new RegExp(`The service answered with the place to read it: ${located.operation.id.replace("/", "\\/")} \\(${located.operation.name}\\), with datasetId ${datasets[1].id}, refreshId ffffffff-0000-4000-8000-00000000000b\\.`, "u"));
  assert.doesNotMatch(items[1].notes[0], /on the same path/u);
  assert.deepEqual(done.counts.records, { accepted: 2 });
  assert.match(items[0].notes[0], /The operation that reads what this one starts is power-bi\/110 \(Datasets_GetRefreshHistory\), on the same path\./u);
  assert.deepEqual(items.map((entry) => entry.accepted), [
    [{ step: "g1", http_status: 202, headers: { "x-ms-request-id": "eeeeeeee-0000-4000-8000-00000000000a" }, headers_not_sent: ["location", "requestid"] }],
    [{ step: "g1", http_status: 202, headers: { location: `https://api.powerbi.com/v1.0/myorg/datasets/${datasets[1].id}/refreshes/ffffffff-0000-4000-8000-00000000000b` }, headers_not_sent: ["requestid", "x-ms-request-id"] }],
  ]);
});

test("the accepted note names a read on the same path for the writes that have one, and for no other", async (t) => {
  const api = await corpusRuntime(t, async () => json(undefined, 404));
  const accepted = api.catalog.list().filter((entry) => entry.retired === undefined && entry.effect === "write").filter((entry) => {
    const contract = JSON.parse(readFileSync(join(corpusRoot, entry.id, "operation-contract", "operation-contract.json"), "utf8"));
    return contract.response.variants.some((variant) => variant.lifecycle.kind === "accepted_untrackable");
  });
  assert.ok(accepted.length >= 6, String(accepted.length));
  const acceptedReads = createAcceptedReads(api.catalog, api.planning.operation);
  const named = accepted.filter((entry) => acceptedReads.readOnPath(entry.id) !== undefined);
  assert.ok(named.length >= 2 && named.length < accepted.length, `${named.length} of ${accepted.length}`);
  for (const entry of named) {
    const read = acceptedReads.readOnPath(entry.id);
    assert.equal(api.catalog.entry(read.id).path, entry.path);
    assert.equal(api.catalog.entry(read.id).effect, "read");
  }
});

test("an accepted write with no read on its own path names the read of the record it acts on, one step up its path, and a write that has a read on its own path does not", async (t) => {
  const api = await corpusRuntime(t, async () => json(undefined, 404));
  const accepted = api.catalog.list().filter((entry) => entry.retired === undefined && entry.effect === "write").filter((entry) => {
    const contract = JSON.parse(readFileSync(join(corpusRoot, entry.id, "operation-contract", "operation-contract.json"), "utf8"));
    return contract.response.variants.some((variant) => variant.lifecycle.kind === "accepted_untrackable");
  });
  const acceptedReads = createAcceptedReads(api.catalog, api.planning.operation);
  const acting = accepted.filter((entry) => acceptedReads.readOnPath(entry.id) === undefined);
  assert.ok(acting.length >= 2, String(acting.length));
  for (const entry of acting) {
    const read = acceptedReads.readOfRecord(entry.id);
    assert.notEqual(read, undefined, `${entry.id}: ${entry.path}`);
    assert.equal(api.catalog.entry(read.id).path, entry.path.slice(0, entry.path.lastIndexOf("/")), entry.id);
    assert.equal(api.catalog.entry(read.id).effect, "read");
  }
});

test("the note of a write the service only accepts names the read of the record it acts on when nothing on its own path reads it", async (t) => {
  const workspace = { id: "aaaaaaaa-0000-4000-8000-000000000001", displayName: "Acted On", type: "Workspace" };
  const capacity = { id: "bbbbbbbb-0000-4000-8000-000000000002", displayName: "Capacity One", sku: "F2", state: "Active", region: "West" };
  const api = await corpusRuntime(t, async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === "GET" && path === "/v1/workspaces") return json({ value: [workspace] });
    if (init.method === "GET" && path === "/v1/capacities") return json({ value: [capacity] });
    if (init.method === "POST" && path.endsWith("/assignToCapacity")) return json(undefined, 202);
    return json({ errorCode: "NotFound" }, 404);
  });
  const request = { goal: { operations: ["fabric/153"] }, answers: { "g1/path_parameters:workspaceId": { match: { displayName: workspace.displayName } }, "g1/body:capacityId": { match: { displayName: capacity.displayName } } } };
  const pending = await settledRun(api, request, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions));
  const done = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  const read = createAcceptedReads(api.catalog, api.planning.operation).readOfRecord("fabric/153");
  assert.match(done.outcome.notes[0], new RegExp(`The operation that reads the record this one acts on is ${read.id.replace("/", "\\/")} \\(${read.name}\\)\\.$`, "u"));
  assert.doesNotMatch(done.outcome.notes[0], /on the same path/u);
});

test("every write the corpus declares as only accepted is told apart from the form, and every other write is not; a write that is tracked is not called accepted-only", async (t) => {
  const api = await corpusRuntime(t, async () => json(undefined, 404));
  const counts = { accepted: 0, other: 0 };
  for (const entry of api.catalog.list().filter((candidate) => candidate.retired === undefined && candidate.effect === "write")) {
    const contract = JSON.parse(readFileSync(join(corpusRoot, entry.id, "operation-contract", "operation-contract.json"), "utf8"));
    const only = contract.response.variants.length > 0 && contract.response.variants.every((variant) => variant.lifecycle.kind === "accepted_untrackable");
    assert.equal((await api.planning.form(entry.id)).accepted_only, only, entry.id);
    counts[only ? "accepted" : "other"] += 1;
  }
  assert.ok(counts.accepted >= 3 && counts.other >= 500, JSON.stringify(counts));
});

test("a location is matched to the read whose path it has, with the IDs it carries, for every read of the corpus; a location no read has names none", async (t) => {
  const api = await corpusRuntime(t, async () => json(undefined, 404));
  const reads = api.catalog.list().filter((entry) => entry.retired === undefined && entry.effect === "read" && entry.method === "GET");
  let matched = 0;
  const acceptedReads = createAcceptedReads(api.catalog, api.planning.operation);
  for (const entry of reads) {
    const values = {};
    const path = entry.path.replace(/\{([^}]+)\}/gu, (_, name) => { values[name] = `id-of-${name}`; return `id-of-${name}`; });
    const found = acceptedReads.readAt(`https://${entry.host}${path}?x=1`);
    assert.notEqual(found, undefined, entry.id);
    assert.equal(api.catalog.entry(found.operation.id).path.split("/").length, entry.path.split("/").length, entry.id);
    if (found.operation.id === entry.id) { assert.deepEqual(found.values, values, entry.id); matched += 1; }
  }
  assert.ok(matched >= reads.length * 0.9, `${matched} of ${reads.length}`);
  assert.equal(acceptedReads.readAt("https://api.fabric.microsoft.com/v1/nothing/like/this/at/all/anywhere"), undefined);
  assert.equal(acceptedReads.readAt("not a url at all ::"), undefined);
});

test("the confirmation of every accepted-only write names its step under starts_work, and that of no other write does", async (t) => {
  const { answered } = await import("./support/driver.mjs");
  const { fakeService } = await import("./support/service.mjs");
  const api = await corpusRuntime(t, fakeService());
  const counts = { accepted: 0, other: 0 };
  const writes = api.catalog.list().filter((candidate) => candidate.retired === undefined && candidate.effect === "write");
  for (const entry of writes) {
    const only = (await api.planning.form(entry.id)).accepted_only === true;
    if (!only && counts.other >= 60) continue;
    let made;
    try { made = await answered(api, [entry.id]); } catch { continue; }
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    const run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    if (run.status !== "needs_confirmation") continue;
    assert.deepEqual(run.confirmation.starts_work, only ? ["g1"] : undefined, entry.id);
    counts[only ? "accepted" : "other"] += 1;
  }
  assert.ok(counts.accepted >= 3 && counts.other >= 40, JSON.stringify(counts));
});

async function cancelCorpus(t, ended) {
  const root = await mkdtemp(join(tmpdir(), "cancel-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "fabric"));
  for (const folder of ["", "fabric"]) for (const entry of await readdir(join(corpusRoot, folder))) if (!["fabric", "369"].includes(entry)) await symlink(join(corpusRoot, folder, entry), join(root, folder, entry));
  await cp(join(corpusRoot, "fabric/369"), join(root, "fabric/369"), { recursive: true });
  const path = join(root, "fabric/369/operation-contract/operation-contract.json");
  const contract = JSON.parse(readFileSync(path, "utf8"));
  const { completion } = contract.response.variants.find((variant) => variant.lifecycle.read !== undefined).lifecycle.read;
  completion.failed_values = completion.failed_values.filter((value) => value !== "Completed");
  delete completion.ended_values;
  if (ended) completion.ended_values = ["Completed"];
  await writeFile(path, JSON.stringify(contract));
  return root;
}

test("a cancel whose run ends in a state that does not decide it is over, in a call and in a run, and without that list in the contract it stays in progress", async (t) => {
  const instance = "ffffffff-0000-4000-8000-000000000001";
  const input = { "path:workspaceId": workspace, "path:itemId": item, "path:jobInstanceId": instance };
  const place = `https://api.fabric.microsoft.com/v1/workspaces/${workspace}/items/${item}/jobs/instances/${instance}`;
  for (const ended of [true, false]) {
    const calls = [];
    const api = await corpusRuntime(t, async (url, init) => {
      calls.push(init.method);
      if (init.method === "POST") return json(undefined, 202, { location: place, "retry-after": "0" });
      const run = { id: instance, itemId: item, jobType: "RunNotebook", invokeType: "Manual", status: calls.includes("POST") ? "Completed" : "InProgress", startTimeUtc: "2027-01-01T00:00:00", endTimeUtc: "2027-01-01T00:01:00", failureReason: null };
      const lists = { workspaces: { id: workspace, displayName: "Sales", type: "Workspace" }, items: { id: item, displayName: "Load", type: "Notebook", workspaceId: workspace }, instances: run };
      const listed = lists[new URL(url).pathname.split("/").at(-1)];
      return json(listed === undefined ? run : { value: [listed] });
    }, { corpus_root: await cancelCorpus(t, ended), sleep: async () => {}, wait: async () => {} });
    const reply = await send(api, "fabric/369", input);
    assert.deepEqual([reply.outcome, reply.stop_reason, reply.operation_complete, typeof reply.resume_token], ended ? ["accepted_untrackable", "ended_undecided", true, "undefined"] : ["in_progress", "poll_response_invalid", false, "string"], JSON.stringify(reply));
    assert.deepEqual(calls, ["POST", "GET"]);
    if (ended) assert.equal(reply.response.data.status, "Completed");
    const noted = { ...api, catalog: { ...api.catalog, entry: (id) => ({ ...api.catalog.entry(id), note: "Read the session." }) } };
    assert.equal((await send(noted, "fabric/369", input)).note, ended ? "Read the session." : undefined);
    calls.length = 0;
    const answers = Object.fromEntries(Object.entries(input).map(([key, value]) => [`g1/${key.replace("path:", "path_parameters:")}`, { value }]));
    const pending = await settledRun(api, { goal: { operations: ["fabric/369"] }, answers }, signal);
    assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions));
    const done = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
    assert.equal(done.status === "completed", ended, JSON.stringify(done));
    assert.equal(JSON.stringify(done).includes("does not tell whether this request took effect"), ended, JSON.stringify(done));
    assert.equal(JSON.stringify(done).includes("cannot see when it finishes"), false);
  }
});

test("a step after a cancel that ended undecided is not sent, for the reason that is true", async (t) => {
  const instance = "ffffffff-0000-4000-8000-000000000001";
  let cancelled = false;
  const sent = [];
  const api = await corpusRuntime(t, async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === "POST") { sent.push(path); cancelled = true; return json(undefined, 202, { location: `https://api.fabric.microsoft.com/v1/workspaces/${workspace}/items/${item}/jobs/instances/${instance}`, "retry-after": "0" }); }
    const run = { id: instance, itemId: item, jobType: "RunNotebook", invokeType: "Manual", status: cancelled ? "Completed" : "InProgress", startTimeUtc: "2027-01-01T00:00:00", failureReason: null };
    const listed = { workspaces: { id: workspace, displayName: "Sales", type: "Workspace" }, items: { id: item, displayName: "Load", type: "Notebook", workspaceId: workspace }, instances: run }[path.split("/").at(-1)];
    return json(listed === undefined ? run : { value: [listed] });
  }, { corpus_root: await cancelCorpus(t, true), sleep: async () => {}, wait: async () => {} });
  const place = (step) => ({ [`${step}/path_parameters:workspaceId`]: { value: workspace }, [`${step}/path_parameters:itemId`]: { value: item } });
  const pending = await settledRun(api, { goal: { operations: ["fabric/369", "fabric/370"] }, answers: { ...place("g1"), "g1/path_parameters:jobInstanceId": { value: instance }, ...place("g2"), "g2/path_parameters:jobType": { value: "RunNotebook" } } }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions));
  const done = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.deepEqual([done.status, sent.length], ["stopped", 1], JSON.stringify(done));
  const text = JSON.stringify(done);
  assert.match(text, /only accepted by the service and it is not known whether it took effect/u);
  assert.doesNotMatch(text, /cannot see when it finishes/u);
});
