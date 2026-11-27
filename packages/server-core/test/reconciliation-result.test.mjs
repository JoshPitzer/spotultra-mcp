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
    resolve: async (_plane, id) => ({ contract: loaded[id], digest: `digest-${id}`, reference: `power-bi/${id}` }),
    compose: async (operation, values) => ({ method: operation.contract.method, url: origin + operation.contract.path.replace(/\{(\w+)\}/g, (_whole, name) => encodeURIComponent(values[`path:${name}`])), headers: {} }),
    dispatch: async (request) => { calls.push(`${request.method} ${new URL(request.url).pathname}`); return answers.shift(); },
    sleep: async () => {},
  };
}

function accept(contract, body, answers, calls, extra = {}) {
  const variant = contract.responseVariants[0];
  return reconcileAccepted({ contract, variant, request: { method: "POST", url: origin + "/v1.0/myorg/groups/g/jobs", headers: {} }, response: { status: 202, headers: {}, body }, limits: lifecycleLimits, values: { "path:groupId": "g" }, retry_after_header: "retry-after", ...services(answers, calls), ...extra });
}

test("a read may take a value from the accepted response body only when it is not followed through a Location header", () => {
  assert.ok(load(documents.start()));
  const target = { kind: "response_location", header: "Location" };
  assert.throws(() => load(documents.start(read({ target, result: undefined }))));
  assert.throws(() => load(documents.start({ ...read(), target, bindings: [{ from: "location:path:groupId", to: "path:groupId" }] })));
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
  assert.deepEqual(plain(result.next_read), { reference: "power-bi/3", digest: "digest-3", values: { "path:groupId": "g", "path:jobId": "j/1" } });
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
