import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { reconcileAccepted } from "../dist/src/lifecycle/index.js";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const settings = await json("../config/execution/settings.json");
const stopReasons = await json("../config/lifecycle/stop-reasons.json");
const outcomes = await json("../config/lifecycle/outcomes.json");
const host = "api.example.test";
const origin = `https://${host}`;

const bound = (name) => ({ from: `path:${name}`, to: `path:${name}` });
const pathMembers = (names) => ({ members: names.map((name) => ({ name, type: "string", required: true })) });
const stateMembers = [{ name: "id", type: "string", always_present: false }, { name: "state", type: "string", always_present: false }];
const copyHeaders = { members: [{ name: "x-copy-id", type: "string", always_present: false }, { name: "x-copy-status", type: "string", always_present: false }] };
const readiness = { path: "response:state", pending_values: ["Provisioning"], succeeded_values: ["Succeeded"], failed_values: ["Failed"] };
const copied = { path: "response_header:x-copy-status", pending_values: ["pending"], succeeded_values: ["success"], failed_values: ["failed", "aborted"] };
const header = (base, extra) => ({ document: "operation-contract", plane: "Fabric", execution_identity: "either", host, ...base, ...extra });

const documents = {
  create: (read) => header({ spotultra_id: "1", operation: "Things_Create", method: "POST", path: "/v1/spaces/{spaceId}/things" }, {
    path_parameters: pathMembers(["spaceId"]),
    response: { variants: [{ status: 201, lifecycle: { kind: "accepted_with_reconciliation_read", read }, root: { type: "object" }, members: stateMembers }] },
  }),
  get: header({ spotultra_id: "2", operation: "Things_Get", method: "GET", path: "/v1/spaces/{spaceId}/things/{thingId}" }, {
    path_parameters: pathMembers(["spaceId", "thingId"]),
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: stateMembers }] },
  }),
  copy: (read) => header({ spotultra_id: "3", operation: "Things_Copy", method: "PUT", path: "/v1/spaces/{spaceId}/files/{name}" }, {
    path_parameters: pathMembers(["spaceId", "name"]),
    response: { variants: [{ status: 202, lifecycle: { kind: "accepted_with_reconciliation_read", read }, headers: copyHeaders }] },
  }),
  properties: header({ spotultra_id: "4", operation: "Things_Properties", method: "HEAD", path: "/v1/spaces/{spaceId}/files/{name}" }, {
    path_parameters: pathMembers(["spaceId", "name"]),
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, headers: copyHeaders }] },
  }),
  remove: (lifecycle) => header({ spotultra_id: "5", operation: "Things_Delete", method: "DELETE", path: "/v1/spaces/{spaceId}/files/{name}" }, {
    path_parameters: pathMembers(["spaceId", "name"]),
    query_parameters: { members: [{ name: "continuation", type: "string", required: false }] },
    response: { variants: [{ status: 200, lifecycle }] },
  }),
};

const readinessRead = (extra = {}) => ({ plane: "Fabric", spotultra_id: "2", bindings: [bound("spaceId"), { from: "response:id", to: "path:thingId" }], completion: readiness, initial: "response:state", ...extra });
const copyRead = (extra = {}) => ({ plane: "Fabric", spotultra_id: "4", bindings: [bound("spaceId"), bound("name")], completion: copied, initial: "response_header:x-copy-status", match: { from: "response_header:x-copy-id", to: "response_header:x-copy-id" }, ...extra });
const load = (value) => loadOperationContractJson(JSON.stringify(value), settings.contract);
const loaded = { 2: load(documents.get), 4: load(documents.properties) };

function follow(contract, response, values, answers, calls, extra = {}) {
  return reconcileAccepted({
    contract, variant: contract.responseVariants[0], request: { method: contract.method, url: origin, headers: {} }, response, limits: settings.lifecycle, values, retry_after_header: "retry-after",
    resolve: async (_plane, id) => ({ contract: loaded[id], digest: `digest-${id}`, reference: `fabric/${id}`, locationHosts: [] }),
    compose: async (operation, given) => ({ method: operation.contract.method, url: origin + operation.contract.path.replace(/\{(\w+)\}/g, (_whole, name) => encodeURIComponent(given[`path:${name}`])), headers: {} }),
    dispatch: async (request) => { calls.push(`${request.method} ${new URL(request.url).pathname}`); return answers.shift(); },
    sleep: async () => {},
    ...extra,
  });
}

const facts = (result) => [result.outcome, result.stop_reason, result.operation_complete, result.follow_up_requests];
const created = (state) => ({ status: 201, headers: {}, body: { id: "t1", ...(state === undefined ? {} : { state }) } });
const accepted = (status, id = "c1") => ({ status: 202, headers: { ...(id === null ? {} : { "x-copy-id": id }), ...(status === undefined ? {} : { "x-copy-status": status }) }, body: null });
const properties = (status, id = "c1") => ({ status: 200, headers: { ...(id === null ? {} : { "x-copy-id": id }), ...(status === undefined ? {} : { "x-copy-status": status }) }, body: null });
const space = { "path:spaceId": "s1" };
const file = { ...space, "path:name": "a.bin" };

test("the loader reads a followed read on any success status, a state in a header, an initial state, a match and a terminal continuation, and refuses malformed ones", () => {
  assert.ok(load(documents.create(readinessRead())));
  assert.ok(load(documents.copy(copyRead())));
  assert.ok(load(documents.remove({ kind: "terminal", continuation: { header: "x-continuation", to: "query:continuation" } })));
  assert.throws(() => load(documents.create(readinessRead({ initial: "request:state" }))));
  assert.throws(() => load(documents.create(readinessRead({ initial: 3 }))));
  assert.throws(() => load(documents.copy(copyRead({ match: { from: "response_header:x-copy-id" } }))));
  assert.throws(() => load(documents.copy(copyRead({ match: { from: "path:name", to: "response_header:x-copy-id" } }))));
  assert.throws(() => load(documents.copy(copyRead({ match: { from: "response_header:x copy", to: "response_header:x-copy-id" } }))));
  assert.throws(() => load(documents.remove({ kind: "terminal", continuation: { header: "x-continuation" } })));
  assert.throws(() => load(documents.remove({ kind: "terminal", continuation: { header: "x-continuation", to: "continuation" } })));
  assert.throws(() => load(documents.remove({ kind: "terminal", continuation: { header: "x-continuation", to: "query:continuation", when: "always" } })));
});

test("a created resource that already reports a settled state is settled with no read", async () => {
  const calls = [];
  const contract = load(documents.create(readinessRead()));
  assert.deepEqual(facts(await follow(contract, created("Succeeded"), space, [], calls)), [outcomes.completed, stopReasons.succeeded, true, 0]);
  assert.deepEqual(facts(await follow(contract, created("Failed"), space, [], calls)), [outcomes.failed, stopReasons.operation_failed, true, 0]);
  assert.deepEqual(calls, []);
});

test("a state that ends the work without deciding it stops the reads and says neither success nor failure, and without that list it stays unknown", async () => {
  const ending = { ...readiness, ended_values: ["Retired"] };
  const contract = load(documents.create(readinessRead({ completion: ending })));
  const state = (value) => ({ status: 200, headers: {}, body: { id: "t1", state: value } });
  const undecided = [outcomes.accepted_untrackable, stopReasons.ended_undecided, true];
  const calls = [];
  const initial = await follow(contract, created("Retired"), space, [], calls);
  assert.deepEqual([facts(initial), initial.tracking, initial.complete], [[...undecided, 0], undefined, false]);
  const followed = await follow(contract, created(), space, [state("Provisioning"), state("Retired")], calls);
  assert.deepEqual([facts(followed), followed.tracking, followed.response.body.state], [[...undecided, 2], undefined, "Retired"]);
  assert.equal(calls.length, 2);
  for (const [value, outcome] of [["Succeeded", outcomes.completed], ["Failed", outcomes.failed]]) assert.equal((await follow(contract, created(), space, [state(value)], [])).outcome, outcome);
  const without = await follow(load(documents.create(readinessRead())), created(), space, [state("Retired")], []);
  assert.deepEqual([facts(without), without.tracking === undefined], [[outcomes.in_progress, stopReasons.poll_response_invalid, false, 1], false]);
  for (const wrong of [["Provisioning"], ["Succeeded"], ["Failed"], ["Retired", "Retired"], [], "Retired", null]) assert.throws(() => load(documents.create(readinessRead({ completion: { ...readiness, ended_values: wrong } }))), JSON.stringify(wrong));
});

test("a created resource still provisioning is not complete: deferred it keeps its read, and followed it is read by its own id until it settles", async () => {
  const calls = [];
  const contract = load(documents.create(readinessRead()));
  const deferred = await follow(contract, created("Provisioning"), space, [], calls, { defer_polling: true });
  assert.deepEqual(facts(deferred), [outcomes.in_progress, stopReasons.accepted_deferred, false, 0]);
  assert.deepEqual(JSON.parse(JSON.stringify(deferred.tracking.values)), { "path:spaceId": "s1", "path:thingId": "t1" });
  const once = await follow(contract, undefined, space, [{ status: 200, headers: {}, body: { id: "t1", state: "Provisioning" } }], calls, { resume: deferred.tracking, single_poll: true });
  assert.deepEqual(facts(once), [outcomes.in_progress, stopReasons.checked_once, false, 1]);
  const followed = await follow(contract, created(), space, [{ status: 200, headers: {}, body: { id: "t1", state: "Provisioning" } }, { status: 200, headers: {}, body: { id: "t1", state: "Succeeded" } }], calls);
  assert.deepEqual(facts(followed), [outcomes.completed, stopReasons.succeeded, true, 2]);
  assert.deepEqual(calls, ["GET /v1/spaces/s1/things/t1", "GET /v1/spaces/s1/things/t1", "GET /v1/spaces/s1/things/t1"]);
});

test("a copy that answers success is complete with no read, and one without an id cannot be followed", async () => {
  const calls = [];
  const contract = load(documents.copy(copyRead()));
  assert.deepEqual(facts(await follow(contract, accepted("success"), file, [], calls)), [outcomes.completed, stopReasons.succeeded, true, 0]);
  assert.deepEqual(facts(await follow(contract, accepted("pending", null), file, [], calls)), [outcomes.accepted_untrackable, stopReasons.accepted_handle_missing, false, 0]);
  assert.deepEqual(calls, []);
});

test("a pending copy is read with HEAD on the destination and interpreted only when the copy id is the same", async () => {
  const contract = load(documents.copy(copyRead()));
  for (const [answer, expected] of [
    [properties("success"), [outcomes.completed, stopReasons.succeeded, true, 1]],
    [properties("failed"), [outcomes.failed, stopReasons.operation_failed, true, 1]],
    [properties("aborted"), [outcomes.failed, stopReasons.operation_failed, true, 1]],
    [properties("success", "c2"), [outcomes.accepted_untrackable, stopReasons.tracked_identity_changed, false, 1]],
    [properties("success", null), [outcomes.accepted_untrackable, stopReasons.tracked_identity_changed, false, 1]],
    [properties(undefined), [outcomes.in_progress, stopReasons.poll_response_invalid, false, 1]],
  ]) {
    const calls = [];
    const deferred = await follow(contract, accepted("pending"), file, [], calls, { defer_polling: true });
    assert.deepEqual(facts(deferred), [outcomes.in_progress, stopReasons.accepted_deferred, false, 0]);
    assert.equal(deferred.tracking.identity, "c1");
    const resumed = await follow(contract, undefined, file, [answer], calls, { resume: deferred.tracking, single_poll: true });
    assert.deepEqual(facts(resumed), expected);
    assert.deepEqual(calls, ["HEAD /v1/spaces/s1/files/a.bin"]);
    const lost = expected[1] === stopReasons.tracked_identity_changed;
    assert.equal(resumed.tracking, lost ? undefined : resumed.tracking);
    assert.equal(resumed.lost_tracking?.identity, lost ? "c1" : undefined);
  }
  const calls = [];
  const waited = await follow(contract, accepted("pending"), file, [properties("pending"), properties("success")], calls);
  assert.deepEqual(facts(waited), [outcomes.completed, stopReasons.succeeded, true, 2]);
  assert.deepEqual(calls, ["HEAD /v1/spaces/s1/files/a.bin", "HEAD /v1/spaces/s1/files/a.bin"]);
});

for (const terminal of ["success", "failed"]) {
  test(`an accepted copy reports ${terminal} on status read 1801 within the original wait`, async () => {
    const contract = load(documents.copy(copyRead()));
    const calls = [];
    const answers = { shift: () => properties(calls.length < 1801 ? "pending" : terminal) };
    const result = await follow(contract, accepted("pending"), file, answers, calls);
    assert.equal(result.outcome, terminal === "success" ? outcomes.completed : outcomes.failed);
    assert.equal(result.operation_complete, true);
    assert.equal(result.polls_fetched, 1801);
    assert.equal(calls.length, 1801);
    assert.ok(calls.every((call) => call === "HEAD /v1/spaces/s1/files/a.bin"));
  });
}

test("cancelling a reconciliation wait stops status reads and retains the accepted copy identity", async () => {
  const controller = new AbortController();
  const calls = [];
  const result = await follow(load(documents.copy(copyRead())), accepted("pending"), file, [properties("pending"), properties("success")], calls, {
    signal: controller.signal, sleep: async () => controller.abort(),
  });
  assert.deepEqual(calls, ["HEAD /v1/spaces/s1/files/a.bin"]);
  assert.equal(result.stop_reason, stopReasons.poll_unavailable);
  assert.equal(result.operation_complete, false);
  assert.equal(result.tracking.identity, "c1");
});
