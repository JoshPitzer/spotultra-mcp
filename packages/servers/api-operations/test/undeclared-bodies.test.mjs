import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readCorpusJson } from "./support/corpus.mjs";
import { writeCorpusFile as put } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { executionConfig, sourcesConfig } from "@spotultra/server-core";

const applied = executionConfig.invoke.applied_message;
const uncertain = executionConfig.invoke.uncertain_message;
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const signal = new AbortController().signal;
const host = "api.fabric.microsoft.com";
const shape = sourcesConfig.shape;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, content: lines, same_record: lines, person: lines, basis: "basis",
};

const bare = (status) => ({ status, lifecycle: { kind: "terminal" } });
const declared = (status) => ({ status, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] });

const writes = [
  {
    name: "a create answered 201", id: "fabric/70", method: "POST", status: 201, input: { "body:displayName": "Sales" },
    contract: (variant) => ({
      document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Things_Create", method: "POST", path: "/v1/things", host, execution_identity: "either",
      body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [{ name: "displayName", type: "string", required: true }] },
      response: { variants: [variant] },
    }),
  },
  {
    name: "a delete answered 200", id: "fabric/71", method: "DELETE", status: 200, input: { "path:thingId": "t-1" },
    contract: (variant) => ({
      document: "operation-contract", plane: "Fabric", spotultra_id: "71", operation: "Things_Delete", method: "DELETE", path: "/v1/things/{thingId}", host, execution_identity: "either",
      path_parameters: { members: [{ name: "thingId", type: "string", required: true }] },
      response: { variants: [variant] },
    }),
  },
];

const undeclared = [
  { kind: "a JSON object with members", body: JSON.stringify({ id: "t-1", displayName: "Sales", state: { active: true } }), type: "application/json; charset=utf-8", media: "application/json" },
  { kind: "an empty JSON object", body: "{}", type: "application/json", media: "application/json" },
  { kind: "a plain-text body", body: "Thing t-1 was processed.", type: "text/plain", media: "text/plain" },
];

async function files(root) {
  const found = [];
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) if (entry.isFile()) found.push(join(entry.parentPath, entry.name));
  return found;
}

async function runtime(t, documents, answer) {
  const root = await mkdtemp(join(tmpdir(), "undeclared-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "undeclared-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  if (documents.some(doc => doc.response.variants.some(v => v.lifecycle.kind === "fabric_core_lro"))) {
    const policies = readCorpusJson("lifecycle-policies.json");
    const policy = policies.fabric_core_lro;
    const read = id => readCorpusJson(id, "operation-contract", "operation-contract.json");
    const status = read(policy.status_operation);
    const ref = status.response.variants[0].members.find(m => m.name === policy.state_path).enum_ref;
    await put(root, "lifecycle-policies.json", policies);
    await put(root, `enum/${ref}/enum.json`, readCorpusJson("enum", String(ref), "enum.json"));
    documents = [...documents, status, read(policy.result_operation)];
  }
  await put(root, "index.json", { ids: { fabric: Object.fromEntries(documents.map((document) => [document.spotultra_id, { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" }])) } });
  for (const document of documents) {
    const folder = `fabric/${document.spotultra_id}`;
    await put(root, `${folder}/operation-contract/operation-contract.json`, document);
    await put(root, `${folder}/what-it-does.md`, `---\ncapability: things/thing/${document.method.toLowerCase()}\npath: ${document.path}\n---\n\n## What it does\n\nWorks on a thing.\n`);
    await put(root, `${folder}/search-terms.md`, "## Search terms\n\n1. thing\n");
  }
  await put(root, "routing-index.json", { entries: [] });
  await put(root, "value-source-rules.json", rules);
  const calls = [];
  const api = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" },
    fetch: async (url, init) => { calls.push({ method: init.method, path: new URL(url).pathname }); return answer(url, init); },
  });
  t.after(() => api.close());
  return { api, calls, downloads };
}

async function send(api, operation, options = {}) {
  return operationHandlers.operation_call(api, { id: operation.id, input: operation.input, ...options }, signal);
}

for (const operation of writes) {
  for (const reply of undeclared) {
    test(`${operation.name} whose contract declares no body completes when the service sends ${reply.kind}, and the body is saved and described`, async (t) => {
      const { api, calls, downloads } = await runtime(t, [operation.contract(bare(operation.status))], () => new Response(reply.body, { status: operation.status, headers: { "content-type": reply.type } }));
      const sent = await send(api, operation);
      assert.equal(sent.error, undefined, JSON.stringify(sent));
      assert.equal(sent.http_status, operation.status);
      assert.equal(sent.outcome, "completed");
      assert.equal(sent.complete, true);
      assert.equal(sent.response.projection_outcome, "body_set_aside");
      assert.equal(sent.response.data, null);
      assert.equal(sent.download, undefined);
      assert.equal(sent.result, undefined);
      const aside = sent.undeclared_body;
      assert.equal(aside.media_type, reply.media);
      assert.equal(aside.bytes, Buffer.byteLength(reply.body));
      assert.match(aside.note, new RegExp(`declares no response body for HTTP ${operation.status}, but the service sent one \\(${reply.media.replace("/", "\\/")}, ${aside.bytes} bytes\\)`, "u"));
      assert.equal(aside.download.bytes, aside.bytes);
      assert.ok(aside.download.path.startsWith(join(downloads, "fabric", operation.id.split("/")[1])), aside.download.path);
      assert.equal(await readFile(aside.download.path, "utf8"), reply.body);
      assert.deepEqual(calls.map((call) => call.method), [operation.method]);
      const again = await send(api, operation);
      assert.equal(again.error, undefined, JSON.stringify(again));
      assert.deepEqual(calls.map((call) => call.method), [operation.method, operation.method]);
    });
  }

  test(`${operation.name} whose contract declares no body completes with nothing saved when no body comes`, async (t) => {
    const answers = [() => new Response(null, { status: operation.status }), () => new Response("", { status: operation.status, headers: { "content-type": "application/json" } })];
    const { api, downloads } = await runtime(t, [operation.contract(bare(operation.status))], () => answers.shift()());
    for (let round = 0; round < 2; round += 1) {
      const sent = await send(api, operation);
      assert.equal(sent.error, undefined, JSON.stringify(sent));
      assert.equal(sent.outcome, "completed");
      assert.equal(sent.response.projection_outcome, "no_content");
      assert.equal(sent.undeclared_body, undefined);
    }
    assert.deepEqual(await files(downloads), []);
  });

  test(`${operation.name} with a declared body still leaves out the members the contract does not declare`, async (t) => {
    const body = JSON.stringify({ id: "t-1", displayName: "Sales", state: { active: true } });
    const { api } = await runtime(t, [operation.contract(declared(operation.status))], () => new Response(body, { status: operation.status, headers: { "content-type": "application/json" } }));
    const sent = await send(api, operation);
    assert.equal(sent.error, undefined, JSON.stringify(sent));
    assert.deepEqual(sent.response.data, { id: "t-1" });
    assert.equal(sent.response.projection_outcome, "projected");
    assert.equal(sent.undeclared_body, undefined);
    assert.equal(await readFile(sent.download.path, "utf8"), body);
  });

  test(`${operation.name} whose answer breaks its declared body is reported as applied, with the status, the outcome, the diagnostic and the saved body`, async (t) => {
    const answers = [
      { body: JSON.stringify({ id: 5 }), type: "application/json", code: "response_contract_violation" },
      { body: "not json", type: "application/json", code: "api_response_invalid" },
    ];
    const settled = { body: JSON.stringify({ id: "t-1" }), type: "application/json" };
    const queue = answers.flatMap((answer) => [answer, settled]);
    const { api, calls } = await runtime(t, [operation.contract(declared(operation.status))], () => { const next = queue.shift(); return new Response(next.body, { status: operation.status, headers: { "content-type": next.type } }); });
    for (const answer of answers) {
      const sent = await send(api, operation);
      assert.equal(sent.error.code, answer.code, JSON.stringify(sent));
      assert.equal(sent.error.message, applied);
      assert.equal(sent.successful_write_response, true);
      assert.equal(sent.requests_attempted, 1);
      assert.equal(sent.http_status, operation.status);
      assert.equal(sent.outcome, "completed");
      assert.equal(sent.plane, "fabric");
      assert.equal(sent.id, operation.id.split("/")[1]);
      assert.equal(await readFile(sent.download.path, "utf8"), answer.body);
      if (answer.code === "response_contract_violation") {
        assert.equal(sent.diagnostic.path, "response:id");
        assert.equal(sent.diagnostic.constraint, "declared_response_shape");
      }
      const again = await send(api, operation);
      assert.equal(again.error, undefined, JSON.stringify(again));
    }
    assert.equal(calls.length, answers.length * 2);
  });

  test(`${operation.name} keeps its uncertain record only when the outcome is unknown, and a rejected write is not called applied`, async (t) => {
    const answers = [
      () => { throw new TypeError("connection reset"); },
      () => new Response(JSON.stringify({ error: { code: "Unavailable", message: "try later" } }), { status: 503, headers: { "content-type": "application/json" } }),
      () => new Response(JSON.stringify({ error: { code: "InvalidInput", message: "bad name" } }), { status: 400, headers: { "content-type": "application/json" } }),
    ];
    for (const [index, answer] of answers.entries()) {
      const { api, calls } = await runtime(t, [operation.contract(bare(operation.status))], answer);
      const sent = await send(api, operation);
      assert.equal(sent.successful_write_response, false);
      assert.notEqual(sent.error.message, applied);
      const again = await send(api, operation);
      if (index < 2) {
        assert.equal(again.error.code, "write_outcome_uncertain", JSON.stringify(again));
        assert.equal(again.error.message, uncertain);
        assert.equal(calls.length, 1);
      } else {
        assert.equal(sent.error.code, "api_error_response");
        assert.equal(again.error.code, "api_error_response", JSON.stringify(again));
        assert.equal(calls.length, 2);
      }
    }
  });
}

test("the planned path's invoker counts a write the service applied as done, never uncertain, whatever came after its answer", async (t) => {
  const [create, remove] = writes;
  const answers = [
    () => new Response("Thing t-1 was processed.", { status: create.status, headers: { "content-type": "text/plain" } }),
    () => new Response("not json", { status: remove.status, headers: { "content-type": "application/json" } }),
    () => { throw new TypeError("connection reset"); },
  ];
  const { api } = await runtime(t, [create.contract(bare(create.status)), remove.contract(declared(remove.status))], () => answers.shift()());
  const invoker = api.executor.invoker;
  const target = (operation) => ({ plane: "fabric", id: operation.id.split("/")[1], values: operation.input });
  const aside = (await invoker.compose(target(create))).composed;
  const set = await invoker.send(aside, context, signal, {});
  assert.equal(set.status, "completed", JSON.stringify(set));
  assert.equal(set.error, undefined);
  assert.equal(invoker.uncertain(aside, context), false);
  const unread = (await invoker.compose(target(remove))).composed;
  const read = await invoker.send(unread, context, signal, {});
  assert.equal(read.status, "completed", JSON.stringify(read));
  assert.equal(read.http_status, remove.status);
  assert.equal(read.error.code, "api_response_invalid");
  assert.equal(read.error.message, applied);
  assert.equal(invoker.uncertain(unread, context), false);
  const lost = (await invoker.compose(target(create))).composed;
  const dropped = await invoker.send(lost, context, signal, {});
  assert.equal(dropped.status, "uncertain");
  assert.equal(invoker.uncertain(lost, context), true);
});

test("an accepted write whose contract declares no body sets aside the body it carries, and a read does the same", async (t) => {
  const [create] = writes;
  const read = {
    document: "operation-contract", plane: "Fabric", spotultra_id: "72", operation: "Things_GetState", method: "GET", path: "/v1/things/{thingId}/state", host, execution_identity: "either",
    path_parameters: { members: [{ name: "thingId", type: "string", required: true }] },
    response: { variants: [bare(200)] },
  };
  const body = JSON.stringify({ id: "t-1", state: "Queued" });
  const { api } = await runtime(t, [create.contract({ status: 202, lifecycle: { kind: "accepted_untrackable" } }), read], (url) => new Response(body, { status: new URL(url).pathname.endsWith("/state") ? 200 : 202, headers: { "content-type": "application/json" } }));
  const accepted = await send(api, create);
  assert.equal(accepted.error, undefined, JSON.stringify(accepted));
  assert.equal(accepted.outcome, "accepted_untrackable");
  assert.equal(accepted.http_status, 202);
  assert.equal(accepted.undeclared_body.bytes, Buffer.byteLength(body));
  assert.equal(await readFile(accepted.undeclared_body.download.path, "utf8"), body);
  const called = await operationHandlers.operation_call(api, { id: "fabric/72", input: { "path:thingId": "t-1" } }, signal);
  assert.equal(called.error, undefined, JSON.stringify(called));
  assert.equal(called.response.projection_outcome, "body_set_aside");
  assert.equal(await readFile(called.undeclared_body.download.path, "utf8"), body);
});

test("a status the contract does not declare is a contract violation with its diagnostic, and after a write it is reported as applied", async (t) => {
  const [create] = writes;
  const { api } = await runtime(t, [create.contract(bare(201))], () => new Response(null, { status: 204 }));
  const sent = await send(api, create);
  assert.equal(sent.error.code, "response_contract_violation");
  assert.equal(sent.error.message, applied);
  assert.equal(sent.http_status, 204);
  assert.equal(sent.successful_write_response, true);
  assert.deepEqual(sent.diagnostic, { path: "response", constraint: "declared_response_status", expected: "operation_contract", actual: "undeclared", observed: 204 });
  const again = await send(api, create);
  assert.equal(again.error.code, "response_contract_violation", JSON.stringify(again));
  assert.equal(again.successful_write_response, true);
});

const followedId = "0b2c1f3e-1111-4222-8333-444455556666";
const longRunning = {
  id: "fabric/73", input: { "body:displayName": "Sales" },
  contract: {
    document: "operation-contract", plane: "Fabric", spotultra_id: "73", operation: "Things_CreateLong", method: "POST", path: "/v1/things", host, execution_identity: "either",
    body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [{ name: "displayName", type: "string", required: true }] },
    response: { variants: [{ status: 202, lifecycle: { kind: "fabric_core_lro", result_status: 200 } }, declared(200)] },
  },
};

function longRunningService(result, states = ["Succeeded"]) {
  return (url) => {
    const path = new URL(url).pathname;
    if (path === `/v1/operations/${followedId}/result`) return new Response(JSON.stringify(result), { status: 200, headers: { "content-type": "application/json" } });
    if (path === `/v1/operations/${followedId}`) {
      const state = states.length > 1 ? states.shift() : states[0];
      return state === undefined ? new Response(null, { status: 500 }) : new Response(JSON.stringify({ status: state }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 202, headers: { location: `https://${host}/v1/operations/${followedId}`, "x-ms-operation-id": followedId, "retry-after": "1" } });
  };
}

test("a long-running write followed by its operation id whose result breaks its contract is reported as applied, with the status, the outcome, the diagnostic and the saved result", async (t) => {
  for (const [result, broken] of [[{ id: 5 }, true], [{ id: "t-1" }, false]]) {
    const { api, calls } = await runtime(t, [longRunning.contract], longRunningService(result));
    const accepted = await send(api, longRunning, { wait_for_completion: false });
    assert.equal(accepted.error, undefined, JSON.stringify(accepted));
    assert.deepEqual([accepted.outcome, accepted.operation_id], ["in_progress", followedId]);
    const followed = await operationHandlers.operation_call(api, { id: longRunning.id, lro_operation_id: followedId }, signal);
    assert.equal(followed.outcome, "completed", JSON.stringify(followed));
    if (broken) {
      assert.equal(followed.error.code, "response_contract_violation");
      assert.equal(followed.error.message, applied);
      assert.equal(followed.successful_write_response, true);
      assert.equal(followed.http_status, 200);
      assert.equal(followed.operation_id, followedId);
      assert.deepEqual([followed.diagnostic.path, followed.diagnostic.constraint], ["response:id", "declared_response_shape"]);
      assert.equal(await readFile(followed.download.path, "utf8"), JSON.stringify(result));
    } else {
      assert.equal(followed.error, undefined, JSON.stringify(followed));
      assert.deepEqual(followed.response.data, result);
    }
    assert.deepEqual(calls.map((call) => call.method), ["POST", "GET", "GET"]);
    const again = await send(api, longRunning, { wait_for_completion: false });
    assert.equal(again.error, undefined, JSON.stringify(again));
    assert.equal(calls.length, 4);
  }
});

test("the planned path's invoker counts a long-running write it resumes as completed when the result breaks its contract", async (t) => {
  const { api, calls } = await runtime(t, [longRunning.contract], longRunningService({ id: 5 }, [undefined, "Succeeded"]));
  const invoker = api.executor.invoker;
  const composed = (await invoker.compose({ plane: "fabric", id: "73", values: longRunning.input })).composed;
  const started = await invoker.send(composed, context, signal, {});
  assert.equal(started.status, "in_progress", JSON.stringify(started));
  assert.equal(started.continuation.operation_id, followedId);
  const resumed = await invoker.resume(started.continuation, context, signal, { project: {} });
  assert.equal(resumed.status, "completed", JSON.stringify(resumed));
  assert.equal(resumed.http_status, 200);
  assert.equal(resumed.error.code, "response_contract_violation");
  assert.equal(resumed.error.message, applied);
  assert.equal(invoker.uncertain(composed, context), false);
  assert.deepEqual(calls.map((call) => call.method), ["POST", "GET", "GET", "GET"]);
});
