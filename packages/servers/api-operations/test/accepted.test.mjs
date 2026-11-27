import { createAcceptedReads } from "../dist/src/composition/accepted.js";
import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { corpusRoot, corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";

const workspace = "aaaaaaaa-0000-4000-8000-000000000001";
const item = "bbbbbbbb-0000-4000-8000-000000000001";
const capacity = "cccccccc-0000-4000-8000-000000000001";
const datasets = [{ id: "dddddddd-0000-4000-8000-000000000001", name: "Sales" }, { id: "dddddddd-0000-4000-8000-000000000002", name: "Costs" }];

const refreshTracked = JSON.parse(readFileSync(join(corpusRoot, "power-bi/111/operation-contract/operation-contract.json"), "utf8")).response.variants.some((variant) => variant.lifecycle.kind === "accepted_with_reconciliation_read");

async function send(api, id, input, wait) {
  const sha = api.catalog.entry(id).contract_sha256;
  const composed = await operationHandlers.operation_compose(api, { id, operation_sha256: sha, input }, signal);
  assert.equal(composed.error, undefined, JSON.stringify(composed));
  return operationHandlers.operation_send(api, { digest: composed.digest, ...(wait === undefined ? {} : { wait_for_completion: wait }) }, signal);
}

test("an accepted answer shows the headers its contract declares, through the real executor, and names a declared header that was not sent", async (t) => {
  const answers = [{ "x-ms-request-id": "eeeeeeee-0000-4000-8000-000000000009", location: `https://api.powerbi.com/v1.0/myorg/datasets/${datasets[0].id}/refreshes/eeeeeeee-0000-4000-8000-000000000009` }, { requestid: "not-declared" }];
  const api = await corpusRuntime(t, async () => json(undefined, 202, answers.shift()));
  const enhanced = await send(api, "power-bi/111", { "path:datasetId": datasets[0].id, "body:type": "Full" }, false);
  if (refreshTracked) assert.deepEqual([enhanced.outcome, enhanced.stop_reason, typeof enhanced.resume_token], ["in_progress", "accepted_deferred", "string"]);
  else assert.deepEqual([enhanced.outcome, enhanced.response.headers["x-ms-request-id"]], ["accepted_untrackable", "eeeeeeee-0000-4000-8000-000000000009"]);
  const plain = await send(api, "power-bi/111", { "path:datasetId": datasets[1].id });
  assert.deepEqual([plain.outcome, plain.stop_reason], ["accepted_untrackable", refreshTracked ? "accepted_handle_missing" : "accepted_untrackable"]);
  assert.equal(plain.response.headers, undefined);
  assert.deepEqual(plain.response.headers_not_sent, ["location", "x-ms-request-id"]);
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
  const said = "refresh every dataset in my workspace";
  const request = { goal: { operations: ["power-bi/111"], need: { said } }, answers: { "g1/path_parameters:datasetId": { from: "person", said, set: "all" } } };
  const plan = await operationHandlers.operation_plan(api, request);
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
  const pending = await settledRun(api, { plan_sha256: plan.plan_sha256, ...request }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  if (refreshTracked) assert.equal(pending.confirmation.writes[0].starts_work, undefined);
  else assert.match(pending.confirmation.writes[0].starts_work, /only accepts this request: each one starts work that goes on after the service answers.*a failure of the work itself is never reported here/u);
  const done = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.equal(sent, 2);
  const acceptedReads = createAcceptedReads(api.catalog, api.planning.operation);
  const located = acceptedReads.readAt(`https://api.powerbi.com/v1.0/myorg/datasets/${datasets[1].id}/refreshes/ffffffff-0000-4000-8000-00000000000b`);
  assert.match(done.items[1].notes[0], new RegExp(`The service answered with the place to read it: ${located.operation.id.replace("/", "\\/")} \\(${located.operation.name}\\), with datasetId ${datasets[1].id}, refreshId ffffffff-0000-4000-8000-00000000000b\\.`, "u"));
  assert.doesNotMatch(done.items[1].notes[0], /on the same path/u);
  assert.deepEqual(done.counts.records, { accepted: 2 });
  assert.match(done.items[0].notes[0], /The operation that reads what this one starts is power-bi\/110 \(Datasets_GetRefreshHistory\), on the same path\./u);
  assert.deepEqual(done.items.map((entry) => entry.accepted), [
    [{ step: "g1", http_status: 202, headers: { "x-ms-request-id": "eeeeeeee-0000-4000-8000-00000000000a" }, headers_not_sent: ["location"] }],
    [{ step: "g1", http_status: 202, headers: { location: `https://api.powerbi.com/v1.0/myorg/datasets/${datasets[1].id}/refreshes/ffffffff-0000-4000-8000-00000000000b` }, headers_not_sent: ["x-ms-request-id"] }],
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

test("the confirmation of every accepted-only write says the request only starts work, and that of no other write does", async (t) => {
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
    const run = await settledRun(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
    if (run.status !== "needs_confirmation") continue;
    const says = run.confirmation.writes.map((write) => write.starts_work);
    if (only) assert.ok(says.every((text) => /only accepts this request/u.test(text ?? "")), entry.id);
    else assert.ok(says.every((text) => text === undefined), entry.id);
    counts[only ? "accepted" : "other"] += 1;
  }
  assert.ok(counts.accepted >= 3 && counts.other >= 40, JSON.stringify(counts));
});
