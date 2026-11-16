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
  max_pages: 10, max_items: 100, max_response_bytes: 1048576, max_duration_ms: 60000, max_polls: 5, min_delay_ms: 0, max_delay_ms: 0, default_delay_ms: 0,
  max_continuation_uri_bytes: 2048, max_continuation_token_bytes: 2048, max_continuation_query_names: 8, max_continuation_query_name_bytes: 64,
};

function poll(headers) {
  const requested = [];
  let time = 0;
  const input = {
    policy,
    contract: { responseVariants: [] },
    variant: { status: 202, lifecycle: { kind: "fabric_core_lro" } },
    request: { method: "POST", url: `${origin}/v1/workspaces/a/semanticModels/b/getDefinition`, headers: {} },
    response: { status: 202, headers, body: null },
    limits,
    now: () => { time += 1; return time; },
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
  let time = 0;
  let index = 0;
  const declaration = { collectionPath: "value", continuationTokenPath: "continuationToken", tokenQueryParameter: "continuationToken" };
  const input = {
    contract: { method: "GET", effect: "read", responseVariants: [] },
    variant: { status: 200, root: { type: "object", members: [{ name: "value", alwaysPresent: true }] }, pagination: declaration },
    request: { method: "GET", url: `${origin}/v1/admin/items`, headers: {} },
    response: { status: 200, headers: {}, body: { value: ["a"], continuationToken: "t1" } },
    limits: { ...limits, min_delay_ms: 1000, default_delay_ms: 2000, page_throttle_retries: 3, max_throttle_wait_ms: 30000, ...pageLimits },
    now: () => { time += 1; return time; },
    sleep: async (milliseconds) => { slept.push(milliseconds); },
    dispatch: async (request) => { requested.push(request.url); return answers[index++]; },
  };
  return followPagination(input).then((result) => ({ result, requested, slept }));
}

const blocked = (seconds) => ({ status: 429, headers: { "retry-after": seconds }, body: { errorCode: "RequestBlocked" } });

test("a page Microsoft throttles is waited for as it asks and read again, keeping the pages already read", async () => {
  const { result, requested, slept } = await pages([blocked("6"), { status: 200, headers: {}, body: { value: ["b"], continuationToken: "t2" } }, { status: 200, headers: {}, body: { value: ["c"] } }]);
  assert.equal(result.complete, true);
  assert.deepEqual(result.response.body.value, ["a", "b", "c"]);
  assert.equal(result.pages_fetched, 3);
  assert.deepEqual(slept, [6000]);
  assert.deepEqual(result.throttle_waits, [{ page: 2, wait_ms: 6000 }]);
  assert.equal(requested.length, 3);
  assert.equal(requested[0], requested[1]);
});

test("a page still throttled after the configured retries, or asking for a longer wait than allowed, ends the read with what was read", async () => {
  const persistent = await pages([blocked("1"), blocked("1"), blocked("1"), blocked("1")]);
  assert.equal(persistent.result.complete, false);
  assert.equal(persistent.result.stop_reason, "page_refused");
  assert.equal(persistent.result.failed_page.response.status, 429);
  assert.deepEqual(persistent.result.response.body.value, ["a"]);
  assert.equal(persistent.result.pages_fetched, 1);
  assert.deepEqual(persistent.slept, [1000, 1000, 1000]);
  const long = await pages([blocked("45")]);
  assert.equal(long.result.stop_reason, "page_refused");
  assert.deepEqual(long.slept, []);
});

test("a lifecycle result counts the requests made after the first one under a name that says so", async () => {
  const read = await pages([blocked("45")]);
  assert.equal(read.result.requests, undefined);
  assert.equal(typeof read.result.follow_up_requests, "number");
  assert.ok(read.result.follow_up_requests >= 1);
});
