import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { followPagination, pollFabricOperation } from "../dist/src/lifecycle/index.js";

const settings = JSON.parse(await readFile(new URL("../config/execution/settings.json", import.meta.url), "utf8"));
const policy = settings.providers.fabric.lifecycle.fabric_core_lro;
const origin = settings.providers.fabric.origins[0];
const regional = "https://wabi-us-east2-b-primary-redirect.analysis.windows.net";
const operationId = "62e06905-da1b-44c4-81f5-9cc23cdfcaf0";
const otherId = "11111111-2222-4333-8444-555555555555";
const limits = {
  max_pages: 10, max_items: 100, max_response_bytes: 1048576, min_delay_ms: 0, max_delay_ms: 0, default_delay_ms: 0,
  max_continuation_uri_bytes: 2048, max_continuation_token_bytes: 2048, max_continuation_query_names: 8, max_continuation_query_name_bytes: 64,
};

function poll(headers) {
  const requested = [];
  const input = {
    policy,
    contract: { responseVariants: [] },
    variant: { status: 202, lifecycle: { kind: "fabric_core_lro" } },
    request: { method: "POST", url: `${origin}/v1/workspaces/a/semanticModels/b/getDefinition`, headers: {} },
    response: { status: 202, headers, body: null },
    limits,
    sleep: async () => undefined,
    dispatch: async (request) => { requested.push(request.url); return { status: 200, headers: {}, body: { status: "Succeeded" } }; },
  };
  return pollFabricOperation(input).then((result) => ({ result, requested }));
}

test("a status location on a regional host is accepted and polling still goes only to the request's own origin", async () => {
  const { result, requested } = await poll({ "x-ms-operation-id": operationId, location: `${regional}/v1/operations/${operationId}` });
  assert.equal(result.outcome, "completed");
  assert.equal(result.operation_id, operationId);
  assert.deepEqual(requested, [`${origin}/v1/operations/${operationId}`]);
});

test("a status location whose path is not the declared status path is refused before any poll", async () => {
  for (const location of [`${regional}/v1/other/${operationId}`, `${regional}/v1/operations/${otherId}`, `${regional}/v1/operations/${operationId}/result`, `http://regional.example/v1/operations/${operationId}`]) {
    const { result, requested } = await poll({ "x-ms-operation-id": operationId, location });
    assert.equal(result.stop_reason, "location_invalid", location);
    assert.equal(result.outcome, "in_progress");
    assert.equal(result.operation_id, undefined);
    assert.deepEqual(requested, []);
  }
});

test("without the operation id header a location on another host is still refused", async () => {
  const { result, requested } = await poll({ location: `${regional}/v1/operations/${operationId}` });
  assert.equal(result.stop_reason, "location_invalid");
  assert.deepEqual(requested, []);
});

function pages(answers, pageLimits = {}) {
  const requested = [];
  const slept = [];
  let index = 0;
  const declaration = { collectionPath: "value", continuationTokenPath: "continuationToken", tokenQueryParameter: "continuationToken" };
  const input = {
    contract: { method: "GET", effect: "read", responseVariants: [] },
    variant: { status: 200, root: { type: "object", members: [{ name: "value", alwaysPresent: true }] }, pagination: declaration },
    request: { method: "GET", url: `${origin}/v1/admin/items`, headers: {} },
    response: { status: 200, headers: {}, body: { value: ["a"], continuationToken: "t1" } },
    limits: { ...limits, min_delay_ms: 1000, default_delay_ms: 2000, ...pageLimits },
    sleep: async (milliseconds) => { slept.push(milliseconds); },
    dispatch: async (request) => { requested.push(request.url); return answers[index++]; },
  };
  return followPagination(input).then((result) => ({ result, requested, slept }));
}

const blocked = (seconds) => ({ status: 429, headers: { "retry-after": seconds }, body: { errorCode: "RequestBlocked" } });

test("a later page refused is reported with what was read, and no time or count of polls ends a read", async () => {
  const refused = await pages([blocked("1")]);
  assert.equal(refused.result.stop_reason, "page_refused");
  assert.equal(refused.result.failed_page.response.status, 429);
  assert.deepEqual(refused.result.response.body.value, ["a"]);
  assert.deepEqual(refused.slept, []);
});

test("a planned read without a page ceiling still detects a repeated continuation and reports a refused page", async () => {
  const repeated = { status: 200, headers: {}, body: { value: [], continuationToken: "t1" } };
  await assert.rejects(pages([repeated], { max_pages: null }), { code: "repeated_pagination_continuation" });

  const refused = await pages([blocked("1")], { max_pages: null });
  assert.equal(refused.result.stop_reason, "page_refused");
  assert.equal(refused.result.complete, false);
  assert.equal(refused.result.failed_page.response.status, 429);

  const bounded = await pages([], { max_pages: 1 });
  assert.equal(bounded.result.stop_reason, "max_pages");
  assert.deepEqual(bounded.requested, []);
});

test("independent record and byte budgets still stop at the exact JSON boundary", async () => {
  const item = { title: 'Sales "東京"', details: [null, "€"] };
  const body = { value: ["a", item] };
  const next = [{ status: 200, headers: {}, body: { value: [item] } }];
  const size = Buffer.byteLength(JSON.stringify(body));
  const exact = await pages(next, { max_items: null, max_response_bytes: size });
  assert.equal(exact.result.complete, true);
  assert.deepEqual(exact.result.response.body, body);
  const short = await pages(next, { max_items: null, max_response_bytes: size - 1 });
  assert.equal(short.result.stop_reason, "aggregate_limit");
  assert.deepEqual(short.result.response.body.value, ["a"]);
  const counted = await pages(next, { max_items: 1 });
  assert.equal(counted.result.stop_reason, "max_items");
  assert.deepEqual(counted.requested, []);
});

test("a lifecycle result counts the requests made after the first one under a name that says so", async () => {
  const read = await pages([{ status: 200, headers: {}, body: { value: ["b"] } }]);
  assert.equal(read.result.requests, undefined);
  assert.equal(typeof read.result.follow_up_requests, "number");
  assert.ok(read.result.follow_up_requests >= 1);
});

test("a Fabric operation that stays running ends its wait at the configured poll limit, in progress with its operation id", async () => {
  const timing = JSON.parse(await readFile(new URL("../config/lifecycle/timing.json", import.meta.url), "utf8"));
  const requested = [];
  const result = await pollFabricOperation({
    policy,
    contract: { responseVariants: [] },
    variant: { status: 202, lifecycle: { kind: "fabric_core_lro" } },
    request: { method: "POST", url: `${origin}/v1/workspaces/a/semanticModels/b/getDefinition`, headers: {} },
    response: { status: 202, headers: { "x-ms-operation-id": operationId }, body: null },
    limits,
    sleep: async () => undefined,
    dispatch: async (request) => { requested.push(request.url); return { status: 200, headers: {}, body: { status: "Running" } }; },
  });
  assert.deepEqual([result.outcome, result.stop_reason, result.operation_id], ["in_progress", "poll_limit", operationId]);
  assert.equal(requested.length, timing.max_polls_per_wait);
});
