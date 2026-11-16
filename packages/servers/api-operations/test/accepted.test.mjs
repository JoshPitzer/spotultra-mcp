import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { corpusRoot, corpusRuntime, json, signal } from "./support/corpus.mjs";

const workspace = "aaaaaaaa-0000-4000-8000-000000000001";
const item = "bbbbbbbb-0000-4000-8000-000000000001";
const capacity = "cccccccc-0000-4000-8000-000000000001";
const datasets = [{ id: "dddddddd-0000-4000-8000-000000000001", name: "Sales" }, { id: "dddddddd-0000-4000-8000-000000000002", name: "Costs" }];

async function send(api, id, input) {
  const sha = api.catalog.entry(id).contract_sha256;
  const composed = await operationHandlers.operation_compose(api, { id, operation_sha256: sha, input }, signal);
  assert.equal(composed.error, undefined, JSON.stringify(composed));
  return operationHandlers.operation_send(api, { digest: composed.digest }, signal);
}

test("an accepted answer shows the headers its contract declares, through the real executor, and names a declared header that was not sent", async (t) => {
  const answers = [{ "x-ms-request-id": "eeeeeeee-0000-4000-8000-000000000009", location: "https://api.powerbi.com/v1.0/myorg/datasets/x/refreshes/eeeeeeee-0000-4000-8000-000000000009" }, { requestid: "not-declared" }];
  const api = await corpusRuntime(t, async () => json(undefined, 202, answers.shift()));
  const enhanced = await send(api, "power-bi/111", { "path:datasetId": datasets[0].id, "body:notifyOption": "NoNotification", "body:type": "Full" });
  assert.equal(enhanced.outcome, "accepted_untrackable");
  assert.deepEqual(enhanced.response.headers, { location: "https://api.powerbi.com/v1.0/myorg/datasets/x/refreshes/eeeeeeee-0000-4000-8000-000000000009", "x-ms-request-id": "eeeeeeee-0000-4000-8000-000000000009" });
  assert.equal(enhanced.response.headers_not_sent, undefined);
  const plain = await send(api, "power-bi/111", { "path:datasetId": datasets[1].id });
  assert.equal(plain.outcome, "accepted_untrackable");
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
    if (init.method === "POST" && path.endsWith("/refreshes")) { sent += 1; return json(undefined, 202, sent === 1 ? { "x-ms-request-id": "eeeeeeee-0000-4000-8000-00000000000a" } : {}); }
    return json({ error: { code: "NotFound" } }, 404);
  });
  const said = "refresh every dataset in my workspace";
  const request = { goal: { operations: ["power-bi/111"], need: { said } }, answers: { "g1/path_parameters:datasetId": { from: "person", said, set: "all" } } };
  const plan = await operationHandlers.operation_plan(api, request);
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
  const pending = await operationHandlers.operation_run(api, { plan_sha256: plan.plan_sha256, ...request }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  const done = await operationHandlers.operation_run(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.equal(sent, 2);
  assert.deepEqual(done.counts.records, { accepted: 2 });
  assert.match(done.items[0].notes[0], /The operation that reads what this one starts is power-bi\/110 \(Datasets_GetRefreshHistory\), on the same path\./u);
  assert.deepEqual(done.items.map((entry) => entry.accepted), [
    [{ step: "g1", http_status: 202, headers: { "x-ms-request-id": "eeeeeeee-0000-4000-8000-00000000000a" }, headers_not_sent: ["location"] }],
    [{ step: "g1", http_status: 202, headers_not_sent: ["location", "x-ms-request-id"] }],
  ]);
});

test("the accepted note names a read on the same path for the writes that have one, and for no other", async (t) => {
  const api = await corpusRuntime(t, async () => json(undefined, 404));
  const accepted = api.catalog.list().filter((entry) => entry.retired === undefined && entry.effect === "write").filter((entry) => {
    const contract = JSON.parse(readFileSync(join(corpusRoot, entry.id, "operation-contract", "operation-contract.json"), "utf8"));
    return contract.response.variants.some((variant) => variant.lifecycle.kind === "accepted_untrackable");
  });
  assert.ok(accepted.length >= 10, String(accepted.length));
  const named = accepted.filter((entry) => api.planning.readOnPath(entry.id) !== undefined);
  assert.ok(named.length >= 2 && named.length < accepted.length, `${named.length} of ${accepted.length}`);
  for (const entry of named) {
    const read = api.planning.readOnPath(entry.id);
    assert.equal(api.catalog.entry(read.id).path, entry.path);
    assert.equal(api.catalog.entry(read.id).effect, "read");
  }
});
