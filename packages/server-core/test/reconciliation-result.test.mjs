import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { reconcileAccepted } from "../dist/src/lifecycle/index.js";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const contractLimits = (await json("../config/execution/settings.json")).contract;
const lifecycleLimits = (await json("../config/execution/settings.json")).lifecycle;
const stopReasons = await json("../config/lifecycle/stop-reasons.json");
const outcomes = await json("../config/lifecycle/outcomes.json");
const host = "api.powerbi.com";
const origin = `https://${host}`;

const completion = { path: "response:status", pending_values: ["Running"], succeeded_values: ["Succeeded"], failed_values: ["Failed"] };
const bound = (name) => ({ from: `path:${name}`, to: `path:${name}` });
const read = (extra = {}) => ({ plane: "PowerBI", spotultra_id: "2", bindings: [bound("groupId"), { from: "response:id", to: "path:jobId" }], completion, result: { plane: "PowerBI", spotultra_id: "3", bindings: [bound("groupId"), bound("jobId")] }, ...extra });
const statusMembers = [{ name: "id", type: "string", always_present: false }, { name: "status", type: "string", always_present: false }];
const pathMembers = (names) => ({ members: names.map((name) => ({ name, type: "string", required: true })) });

const documents = {
  start: (lifecycleRead = read()) => ({
    document: "operation-contract", plane: "PowerBI", spotultra_id: "1", operation: "Jobs_Start", method: "POST", path: "/v1.0/myorg/groups/{groupId}/jobs", host, execution_identity: "either",
    path_parameters: pathMembers(["groupId"]),
    response: { variants: [{ status: 202, lifecycle: { kind: "accepted_with_reconciliation_read", read: lifecycleRead }, root: { type: "object" }, members: statusMembers }] },
  }),
  status: {
    document: "operation-contract", plane: "PowerBI", spotultra_id: "2", operation: "Jobs_Get", method: "GET", path: "/v1.0/myorg/groups/{groupId}/jobs/{jobId}", host, execution_identity: "either",
    path_parameters: pathMembers(["groupId", "jobId"]),
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: statusMembers }, { status: 202, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: statusMembers }] },
  },
  file: {
    document: "operation-contract", plane: "PowerBI", spotultra_id: "3", operation: "Jobs_GetFile", method: "GET", path: "/v1.0/myorg/groups/{groupId}/jobs/{jobId}/file", host, execution_identity: "either",
    path_parameters: pathMembers(["groupId", "jobId"]),
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" } }] },
  },
};

const plain = (value) => JSON.parse(JSON.stringify(value));
const load = (value) => loadOperationContractJson(JSON.stringify(value), contractLimits);
const loaded = { 2: load(documents.status), 3: load(documents.file) };

function services(answers, calls) {
  return {
    resolve: async (_plane, id) => ({ contract: loaded[id], digest: `digest-${id}`, reference: `power-bi/${id}`, locationHosts: [] }),
    compose: async (operation, values) => ({ method: operation.contract.method, url: origin + operation.contract.path.replace(/\{(\w+)\}/g, (_whole, name) => encodeURIComponent(values[`path:${name}`])), headers: {} }),
    dispatch: async (request) => { calls.push(`${request.method} ${new URL(request.url).pathname}`); return answers.shift(); },
    sleep: async () => {},
  };
}

function accept(contract, body, answers, calls, extra = {}) {
  const variant = contract.responseVariants[0];
  return reconcileAccepted({ contract, variant, request: { method: "POST", url: origin + "/v1.0/myorg/groups/g/jobs", headers: {} }, response: { status: 202, headers: {}, body }, limits: lifecycleLimits, values: { "path:groupId": "g" }, retry_after_header: "retry-after", ...services(answers, calls), ...extra });
}

test("a read may take a value from the accepted body or a response header, and a result read only without a Location target", () => {
  assert.ok(load(documents.start()));
  const target = { kind: "response_location", header: "Location" };
  const { result: _result, ...unresulted } = read();
  assert.ok(load(documents.start({ ...unresulted, target, bindings: [bound("groupId"), { from: "response_header:x-ms-request-id", to: "path:jobId" }] })));
  assert.ok(load(documents.start({ ...unresulted, target: { ...target, origin: "contracted" } })));
  assert.throws(() => load(documents.start({ ...unresulted, target: { ...target, origin: "anywhere" } })));
  assert.throws(() => load(documents.start(read({ target }))));
  assert.throws(() => load(documents.start({ ...unresulted, bindings: [{ from: "request_header:x", to: "path:jobId" }] })));
});

test("a result read binds only the status read's own request inputs", () => {
  assert.throws(() => load(documents.start(read({ result: { plane: "PowerBI", spotultra_id: "3", bindings: [{ from: "response:id", to: "path:jobId" }] } }))));
  assert.throws(() => load(documents.start(read({ result: { plane: "PowerBI", spotultra_id: "3", bindings: [bound("groupId")], extra: true } }))));
});

test("an accepted job is followed by its status read with the id from the accepted body, and on success names the result read with the same identifiers", async () => {
  const calls = [];
  const answers = [{ status: 202, headers: {}, body: { id: "j/1", status: "Running" } }, { status: 200, headers: {}, body: { id: "j/1", status: "Succeeded" } }];
  const result = await accept(load(documents.start()), { id: "j/1", status: "NotStarted" }, answers, calls);
  assert.deepEqual(calls, ["GET /v1.0/myorg/groups/g/jobs/j%2F1", "GET /v1.0/myorg/groups/g/jobs/j%2F1"]);
  assert.deepEqual([result.outcome, result.stop_reason, result.operation_complete, result.result_complete], [outcomes.succeeded_result_pending, stopReasons.succeeded, true, false]);
  assert.deepEqual(plain(result.next_read), { reference: "power-bi/3", values: { "path:groupId": "g", "path:jobId": "j/1" } });
});

test("a deferred job keeps the status read's values in its tracking, so a resumed success still names the result read", async () => {
  const calls = [];
  const contract = load(documents.start());
  const deferred = await accept(contract, { id: "j1" }, [], calls, { defer_polling: true });
  assert.deepEqual([deferred.outcome, deferred.stop_reason, calls.length], [outcomes.in_progress, stopReasons.accepted_deferred, 0]);
  assert.deepEqual(plain(deferred.tracking.values), { "path:groupId": "g", "path:jobId": "j1" });
  const resumed = await accept(contract, undefined, [{ status: 200, headers: {}, body: { status: "Succeeded" } }], calls, { resume: deferred.tracking, single_poll: true });
  assert.deepEqual(calls, ["GET /v1.0/myorg/groups/g/jobs/j1"]);
  assert.deepEqual(plain(resumed.next_read.values), { "path:groupId": "g", "path:jobId": "j1" });
});

test("a failed job names no result read", async () => {
  const result = await accept(load(documents.start()), { id: "j1" }, [{ status: 200, headers: {}, body: { status: "Failed" } }], []);
  assert.deepEqual([result.outcome, result.stop_reason, result.next_read], [outcomes.failed, stopReasons.operation_failed, undefined]);
});

test("an accepted body without the bound value is untrackable, sends nothing more and offers no continuation", async () => {
  for (const body of [{}, { id: null }, { id: "" }, undefined]) {
    const calls = [];
    const result = await accept(load(documents.start()), body, [], calls);
    assert.deepEqual([result.outcome, result.stop_reason, result.tracking, calls.length], [outcomes.accepted_untrackable, stopReasons.accepted_handle_missing, undefined, 0], JSON.stringify(body));
  }
});

const refresh = {
  start: {
    document: "operation-contract", plane: "PowerBI", spotultra_id: "4", operation: "Refresh_Start", method: "POST", path: "/v1.0/myorg/groups/{groupId}/refreshes", host, execution_identity: "either",
    path_parameters: pathMembers(["groupId"]),
    response: { variants: [{ status: 202, lifecycle: { kind: "accepted_with_reconciliation_read", read: { plane: "PowerBI", spotultra_id: "5", target: { kind: "response_location", header: "Location", origin: "contracted" }, bindings: [bound("groupId"), { from: "response_header:x-ms-request-id", to: "path:refreshId" }], completion: { path: "response:status", pending_values: [], succeeded_values: ["Completed"], failed_values: ["Failed"] } } }, headers: { members: [{ name: "location", type: "string", always_present: false }, { name: "x-ms-request-id", type: "string", always_present: false }] } }] },
  },
  status: {
    document: "operation-contract", plane: "PowerBI", spotultra_id: "5", operation: "Refresh_Get", method: "GET", path: "/v1.0/myorg/groups/{groupId}/refreshes/{refreshId}", host, execution_identity: "either",
    path_parameters: pathMembers(["groupId", "refreshId"]),
    response: { variants: [
      { status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: statusMembers },
      { status: 202, lifecycle: { kind: "accepted_with_reconciliation_read", read: { plane: "PowerBI", spotultra_id: "5", bindings: [bound("groupId"), bound("refreshId")], completion: { path: "response:status", pending_values: [], succeeded_values: ["Completed"], failed_values: ["Failed"] } } }, root: { type: "object" }, members: statusMembers },
    ] },
  },
};
loaded[5] = load(refresh.status);
const regional = /^wabi-[a-z0-9-]+-redirect\.analysis\.windows\.net$/u;

function acceptRefresh(headers, answers, calls, { delaySeconds, ...extra } = {}) {
  const document = structuredClone(refresh.start);
  if (delaySeconds !== undefined) document.response.variants[0].lifecycle.read.poll_delay_seconds = delaySeconds;
  const contract = load(document);
  const base = services(answers, calls);
  const resolve = async (plane, id) => ({ ...(await base.resolve(plane, id)), locationHosts: [regional] });
  return reconcileAccepted({ contract, variant: contract.responseVariants[0], request: { method: "POST", url: origin + "/v1.0/myorg/groups/g/refreshes", headers: {} }, response: { status: 202, headers, body: null }, limits: lifecycleLimits, values: { "path:groupId": "g" }, retry_after_header: "retry-after", ...base, resolve, ...extra });
}

test("a contracted Location on an allowed regional host is read on the contracted host, and the read's own 202 is pending", async () => {
  const calls = [];
  const answers = [{ status: 202, headers: {}, body: { status: "Unknown" } }, { status: 200, headers: {}, body: { status: "Completed" } }];
  const result = await acceptRefresh({ location: "https://wabi-west-redirect.analysis.windows.net/v1.0/myorg/groups/g/refreshes/r1", "x-ms-request-id": "r1" }, answers, calls);
  assert.deepEqual([result.outcome, result.stop_reason, result.polls_fetched], [outcomes.completed, stopReasons.succeeded, 2]);
  assert.deepEqual(calls, ["GET /v1.0/myorg/groups/g/refreshes/r1", "GET /v1.0/myorg/groups/g/refreshes/r1"]);
});

test("an accepted answer without its contracted Location is followed from the id in its header, which its result and its status read carry", async () => {
  const calls = [];
  const values = { "path:groupId": "g", "path:refreshId": "r1" };
  const done = await acceptRefresh({ "x-ms-request-id": "r1" }, [{ status: 202, headers: { "x-ms-request-id": "other" }, body: { status: "Unknown" } }, { status: 200, headers: { "x-ms-request-id": "another" }, body: { status: "Completed" } }], calls);
  assert.deepEqual([done.outcome, done.polls_fetched, { ...done.located }], [outcomes.completed, 2, values]);
  assert.deepEqual(calls, ["GET /v1.0/myorg/groups/g/refreshes/r1", "GET /v1.0/myorg/groups/g/refreshes/r1"]);
  const pending = await acceptRefresh({ "x-ms-request-id": "r1" }, [], [], { defer_polling: true });
  assert.deepEqual([pending.outcome, pending.stop_reason, { ...pending.tracking.located }], [outcomes.in_progress, stopReasons.accepted_deferred, values]);
});

test("a followed answer is read at the delay its contract states, unless a pending read states its own", async () => {
  const waits = [];
  const sleep = async (milliseconds) => { waits.push(milliseconds); };
  const limits = { ...lifecycleLimits, min_delay_ms: 1000, default_delay_ms: 2000 };
  const running = (headers) => ({ status: 202, headers, body: { status: "Unknown" } });
  const done = await acceptRefresh({ "x-ms-request-id": "r1" }, [running({}), running({ "retry-after": "40" }), { status: 200, headers: {}, body: { status: "Completed" } }], [], { limits, sleep, delaySeconds: 15 });
  assert.equal(done.outcome, outcomes.completed);
  assert.equal(waits.reduce((total, wait) => total + wait, 0), 15000 + 15000 + 40000, waits.join(", "));
  for (const delaySeconds of [0, -1, 1.5, "15", null]) assert.throws(() => acceptRefresh({}, [], [], { delaySeconds }), undefined, String(delaySeconds));
});

test("a contracted Location that is on another host, in another scope or with another id than the header, or an answer without the header, leaves the job untrackable", async () => {
  for (const headers of [{}, { location: "https://example.com/v1.0/myorg/groups/g/refreshes/r1", "x-ms-request-id": "r1" }, { location: origin + "/v1.0/myorg/groups/h/refreshes/r1", "x-ms-request-id": "r1" }, { location: origin + "/v1.0/myorg/groups/g/refreshes/r1", "x-ms-request-id": "r2" }, { location: origin + "/v1.0/myorg/groups/g/refreshes/r1" }]) {
    const calls = [];
    const result = await acceptRefresh(headers, [], calls);
    assert.deepEqual([result.outcome, result.stop_reason, result.tracking, calls.length], [outcomes.accepted_untrackable, stopReasons.accepted_handle_missing, undefined, 0], JSON.stringify(headers));
  }
});
