import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadLongRunningPolicy } from "../dist/src/assembly/long-running.js";
import { loadOperationCorpus, classifyOperationState } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { Agent } from "undici";
import { readFile } from "node:fs/promises";
import test, { after } from "node:test";
import { followPagination, pollLongRunningOperation } from "../dist/src/lifecycle/index.js";
import { createOperationTransport } from "../dist/src/execution/transport.js";

const dispatcher = new Agent();
after(() => dispatcher.close());

const settings = JSON.parse(await readFile(new URL("../config/execution/settings.json", import.meta.url), "utf8"));
const fixture = JSON.parse(await readFile(new URL("./support/settings.json", import.meta.url), "utf8"));
const corpus_root = process.env[fixture.corpus_environment_variable] ?? fileURLToPath(new URL(fixture.sibling_corpus, new URL("./support/settings.json", import.meta.url)));
const { catalog } = await loadOperationCorpus({ corpus_root });
const policy = catalog.longRunning;
const origin = settings.providers.fabric.origins[0];
const regional = "https://wabi-us-east2-b-primary-redirect.analysis.windows.net";
const operationId = "62e06905-da1b-44c4-81f5-9cc23cdfcaf0";
const otherId = "11111111-2222-4333-8444-555555555555";
const limits = {
  max_pages: 10, max_items: 100, max_response_bytes: 1048576, min_delay_ms: 0, default_delay_ms: 0,
  max_continuation_uri_bytes: 2048, max_continuation_token_bytes: 2048, max_continuation_query_names: 8, max_continuation_query_name_bytes: 64,
};

function poll(headers, options = {}) {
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
  return pollLongRunningOperation({ ...input, ...options }).then((result) => ({ result, requested }));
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

test("cancelling a Fabric wait during the polling delay preserves the operation ID and sends no further read", async () => {
  const controller = new AbortController();
  let polls = 0;
  const { result } = await poll({ "x-ms-operation-id": operationId }, {
    signal: controller.signal,
    sleep: async () => { if (polls === 1) controller.abort(); },
    dispatch: async () => {
      polls++;
      return { status: 200, headers: {}, body: { status: polls === 1 ? "Running" : "Succeeded" } };
    },
  });
  assert.equal(polls, 1);
  assert.equal(result.complete, false);
  assert.equal(result.operation_id, operationId);
  assert.equal(result.stop_reason, "poll_unavailable");
});

test("Fabric polling honors accepted and pending Retry-After intervals", async () => {
  const slept = [];
  let polls = 0;
  const result = await poll({ "x-ms-operation-id": operationId, "retry-after": "20" }, {
    limits: { ...limits, min_delay_ms: 1000, default_delay_ms: 2000 },
    sleep: async (milliseconds) => { slept.push(milliseconds); },
    dispatch: async () => ({ status: 200, headers: { "retry-after": "30" }, body: { status: ++polls === 1 ? "Running" : "Succeeded" } }),
  });
  assert.deepEqual(slept, [20000, 30000]);
  assert.equal(result.result.outcome, "completed");
  assert.equal(result.result.operation_id, operationId);
  assert.equal(polls, 2);
});

test("a service interval longer than one Node timer elapses before the next poll", async () => {
  const slept = [];
  const { result, requested } = await poll({ "x-ms-operation-id": operationId, "retry-after": "2147484" }, {
    sleep: async (milliseconds) => { slept.push(milliseconds); },
  });
  assert.deepEqual(slept, [2147483647, 353]);
  assert.equal(requested.length, 1);
  assert.equal(result.outcome, "completed");
});

test("accepted polling and throttled reads wait for each service interval without repeating the accepted request", async () => {
  let time = 0;
  const requests = [];
  const slept = [];
  const responses = [
    new Response(null, { status: 202, headers: { "x-ms-operation-id": operationId, "retry-after": "20" } }),
    new Response("{}", { status: 429, headers: { "content-type": "application/json", "retry-after": "30" } }),
    new Response(JSON.stringify({ status: "Running" }), { headers: { "content-type": "application/json", "retry-after": "40" } }),
    new Response(JSON.stringify({ status: "Succeeded" }), { headers: { "content-type": "application/json" } }),
  ];
  const sleep = async (milliseconds) => { slept.push(milliseconds); time += milliseconds; };
  const dispatch = createOperationTransport({
    providers: settings.providers,
    credentials: { acquire: async () => "test-token" },
    limits: {}, sleep,
    fetch: async (url, init) => {
      requests.push({ method: init.method, path: new URL(url).pathname, time });
      return responses.shift();
    },
  }, { tenant_id: "tenant", account_id: "account" }, "delegated", { attempted: 0, successful_write_response: false, downloads: [] }, false, () => dispatcher);
  const request = { method: "POST", url: `${origin}/v1/workspaces/a/notebooks/b/getDefinition`, headers: {} };
  const response = await dispatch(request);
  const result = await pollLongRunningOperation({
    policy, contract: { responseVariants: [] }, variant: { status: 202, lifecycle: { kind: "fabric_core_lro" } },
    request, response, limits: settings.lifecycle, dispatch, sleep,
  });
  assert.equal(result.outcome, "completed");
  assert.equal(result.operation_id, operationId);
  assert.deepEqual(slept, [20000, 30000, 40000]);
  assert.deepEqual(requests.map(({ method, time }) => [method, time]), [["POST", 0], ["GET", 20000], ["GET", 50000], ["GET", 90000]]);
  assert.ok(requests.slice(1).every(({ path }) => path === `/v1/operations/${operationId}`));
});

async function changedPolicy(role, change, refreshDigest = true) {
  const original = catalog.entry(policy[role].id);
  const document = JSON.parse(await catalog.readText(original.contract_path, Infinity));
  change(document.lifecycle_tracking, document);
  const text = JSON.stringify(document);
  const updated = {
    ...original, lifecycle_tracking: document.lifecycle_tracking !== undefined,
    contract_sha256: refreshDigest ? createHash("sha256").update(text).digest("hex") : original.contract_sha256,
  };
  return loadLongRunningPolicy({
    ...catalog,
    list: () => catalog.list().map(entry => entry.id === original.id ? updated : entry),
    entry: id => id === original.id ? updated : catalog.entry(id),
    readText: async (file, bound) => file === original.contract_path ? text : catalog.readText(file, bound),
  });
}

test("the loader rejects repeated tracking keys even when the last value is valid", async () => {
  const entry = catalog.entry(policy.result.id);
  const json = JSON.stringify(JSON.parse(await catalog.readText(entry.contract_path, Infinity)));
  const load = text => loadOperationContractJson(text, settings.contract);
  assert.equal(load(json).lifecycleTracking.role, "result");
  for (const [key, value] of [["execution_identity", "null"], ["lifecycle_tracking", "{}"], ["role", '"status"'], ["200", "202"]]) {
    const token = JSON.stringify(key) + ":";
    const duplicate = json.replace(token, token + value + "," + token);
    assert.notEqual(duplicate, json);
    assert.deepEqual(JSON.parse(duplicate), JSON.parse(json));
    assert.throws(() => load(duplicate), { message: "Operation contract is invalid" });
  }
});

test("tracking contracts are discovered by role and both digests protect the policy", async () => {
  assert.equal(policy.status.id, "fabric/91");
  assert.equal(policy.result.id, "fabric/92");
  for (const role of ["status", "result"]) {
    await assert.rejects(changedPolicy(role, (_, doc) => { delete doc.lifecycle_tracking; }), { code: "invalid_lro_policy" });
    await assert.rejects(changedPolicy(role, () => {}, false), { code: "invalid_lro_policy" });
    await assert.rejects(changedPolicy(role, p => { p.kind = "other"; }), { code: "invalid_lro_policy" });
  }
  const reversed = await loadLongRunningPolicy({ ...catalog, list: () => [...catalog.list()].reverse() });
  assert.deepEqual(reversed, policy);
  const result = catalog.entry(policy.result.id);
  const duplicate = JSON.parse(await catalog.readText(result.contract_path, Infinity)).lifecycle_tracking;
  await assert.rejects(changedPolicy("status", (_, doc) => { doc.lifecycle_tracking = duplicate; }), { code: "invalid_lro_policy" });
  const changed = await changedPolicy("result", p => { p.transient_result_statuses.push(503); });
  assert.notEqual(changed.sha256, policy.sha256);
  assert.ok(changed.transient_result_statuses.includes(503));
});

test("the tracking reads, state groups and result mappings are checked before execution", async () => {
  for (const change of [
    (_, doc) => { doc.method = "POST"; },
    (_, doc) => { doc.spotultra_id = "999999"; },
    p => { p.role = "unexpected"; },
    p => { p.operation_id_header = "bad\r\nheader"; },
    p => { p.state_path = "missing"; },
    p => { p.failed_values.push(p.pending_values[0]); },
    p => { p.pending_values.pop(); },
    p => { p.status_path_template = "https://other.example/status"; },
  ]) await assert.rejects(changedPolicy("status", change), { code: "invalid_lro_policy" });
  for (const change of [
    (_, doc) => { doc.path = policy.status.path; },
    p => { p.transient_result_statuses.push(200); },
    p => { p.result_status_aliases = { 404: 201 }; },
    p => { p.result_status_aliases = {}; },
    p => { p.pending_values = ["Running"]; },
  ]) await assert.rejects(changedPolicy("result", change), { code: "invalid_lro_policy" });
  await assert.rejects(loadLongRunningPolicy({ ...catalog, readText: async () => { throw new Error("missing"); } }), { code: "invalid_lro_policy" });
});

test("the loaded corpus supplies the ID header and the state classifications for the poller and CLI", async () => {
  const changed = await changedPolicy("status", p => {
    p.operation_id_header = "x-test-handle";
    [p.failed_values, p.succeeded_values] = [p.succeeded_values, p.failed_values];
  });
  assert.notEqual(changed.sha256, policy.sha256);
  assert.equal(classifyOperationState(changed, { status: "Succeeded" }), "failed");
  assert.equal(classifyOperationState(changed, { status: "Other" }), "unknown");
  const { result } = await poll({ "x-test-handle": operationId }, { policy: changed });
  assert.equal(result.outcome, "failed");
  assert.equal(result.operation_id, operationId);
});

test("result retrieval keeps the HTTP status distinct from the producer schema and handles transient results", async () => {
  const variant = { status: 202, lifecycle: { kind: "fabric_core_lro", resultStatus: 201 } };
  const contract = { responseVariants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" } }] };
  for (const code of [200, 201, 202, 404, 409, 429, 400]) {
    const requested = [];
    const { result } = await poll({ "x-ms-operation-id": operationId }, {
      variant, contract,
      dispatch: async request => {
        requested.push(request.url);
        return request.url.endsWith("/result")
          ? { status: code, headers: {}, body: { id: "created" } }
          : { status: 200, headers: {}, body: { status: "Succeeded" } };
      },
    });
    assert.deepEqual(requested, [origin + "/v1/operations/" + operationId, origin + "/v1/operations/" + operationId + "/result"]);
    assert.equal(result.result_status, code);
    if (code === 200 || code === 201) {
      assert.equal(result.outcome, "completed");
      assert.equal(result.response_contract_status, 201);
    } else assert.equal(result.outcome, code === 400 ? "succeeded_result_unavailable" : "succeeded_result_pending");
  }
});

test("each tracking request names the read it makes, and the request itself carries only what is sent", async () => {
  const variant = { status: 202, lifecycle: { kind: "fabric_core_lro", resultStatus: 200 } };
  const contract = { responseVariants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" } }] };
  const states = ["Running", "Succeeded", "Succeeded"];
  const sent = [];
  const { result } = await poll({ "x-ms-operation-id": operationId }, {
    variant, contract,
    dispatch: async (request, _signal, _intake, read) => { sent.push([request, read]); return { status: 200, headers: {}, body: { status: states.shift() } }; },
  });
  assert.equal(result.outcome, "completed");
  assert.deepEqual(sent.map(([, read]) => read), [policy.status, policy.status, policy.result]);
  const status = { method: "GET", url: `${origin}/v1/operations/${operationId}`, headers: {} };
  assert.deepEqual(sent.map(([request]) => request), [status, status, { ...status, url: `${status.url}/result` }]);
});
