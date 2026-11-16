import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createApiOperationsRuntime } from "../dist/src/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";

const shape = JSON.parse(await readFile(new URL("../config/sources/shape.json", import.meta.url), "utf8"));
const settings = JSON.parse(await readFile(new URL("../config/execution/settings.json", import.meta.url), "utf8"));
const references = JSON.parse(await readFile(new URL("../config/execution/references.json", import.meta.url), "utf8"));
const limits = settings.limits.requests;
const tenant = "11111111-2222-4333-8444-555555555555";
const workspaceA = "aaaaaaaa-0000-4000-8000-000000000001";
const workspaceB = "bbbbbbbb-0000-4000-8000-000000000002";
const item = "cccccccc-0000-4000-8000-000000000003";
const signal = new AbortController().signal;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, same_record: lines, person: lines, content: lines, basis: "basis",
};

const part = { type: "object", members: [{ name: "path", type: "string", always_present: true }, { name: "payload", type: "string", always_present: true }, { name: "payloadType", type: "string", always_present: true, enum_ref: 23 }] };
const producer = {
  document: "operation-contract", plane: "Fabric", spotultra_id: "365", operation: "Items_GetItemDefinition", method: "POST", path: "/v1/workspaces/{workspaceId}/items/{itemId}/getDefinition", host: "api.fabric.microsoft.com", execution_identity: "delegated_only", effect: "read",
  path_parameters: { members: [{ name: "workspaceId", type: "string", required: true, format: "uuid" }, { name: "itemId", type: "string", required: true, format: "uuid" }] },
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "definition.format", type: "string", always_present: false }, { name: "definition.parts", type: "array", always_present: true, items: part }] }] },
};
const consumer = {
  document: "operation-contract", plane: "Fabric", spotultra_id: "344", operation: "Items_CreateItem", method: "POST", path: "/v1/workspaces/{workspaceId}/items", host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  path_parameters: { members: [{ name: "workspaceId", type: "string", required: true, format: "uuid" }] },
  body: {
    required: true, root: { type: "object" }, additional_properties_allowed: false,
    members: [
      { name: "displayName", type: "string", required: true }, { name: "type", type: "string", required: true }, { name: "definition.format", type: "string", required: false },
      { name: "definition.parts", type: "array", required: false, items: { type: "object", members: [{ name: "path", type: "string", required: true }, { name: "payload", type: "string", required: true }, { name: "payloadType", type: "string", required: true, enum_ref: 272 }] } },
    ],
  },
  response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
};

function payload(bytes) {
  return Buffer.alloc(bytes, "spotultra").toString("base64");
}

function definition(largest) {
  return { format: "PBIR-Legacy", parts: [{ path: "definition.pbir", payload: payload(600), payloadType: "InlineBase64" }, { path: "report.json", payload: payload(largest), payloadType: "InlineBase64" }] };
}

async function write(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
}

async function setup(t, largest = 30000, extend = async () => {}) {
  const root = await mkdtemp(join(tmpdir(), "content-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "content-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  await write(root, "index.json", { ids: { fabric: { 365: { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" }, 344: { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" } } } });
  for (const document of [producer, consumer]) {
    const id = document.spotultra_id;
    await write(root, `fabric/${id}/operation-contract/operation-contract.json`, document);
    await write(root, `fabric/${id}/what-it-does.md`, `---\ncapability: items/item/${document.operation}\npath: ${document.path}\n---\n\n## What it does\n\n${document.operation}.\n`);
    await write(root, `fabric/${id}/search-terms.md`, `## Search terms\n\n1. ${document.operation}\n`);
  }
  await extend(root);
  await write(root, "routing-index.json", { entries: [] });
  await write(root, "value-source-rules.json", rules);
  await write(root, "enum/23/enum.json", { id: 23, type: "string", closed: false, values: ["InlineBase64"] });
  await write(root, "enum/272/enum.json", { id: 272, type: "string", closed: true, values: ["InlineBase64"] });
  const state = { account: "tester", sent: [], definition: definition(largest) };
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => ({ tenant_id: tenant, account_id: state.account }), credentials: { acquire: async () => "test-token" },
    fetch: async (url, init) => {
      if (String(url).endsWith("/getDefinition")) return new Response(JSON.stringify({ definition: state.definition }), { status: 200, headers: { "content-type": "application/json" } });
      state.sent.push({ url: String(url), body: JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8")) });
      return new Response(JSON.stringify({ id: "new-item" }), { status: 201, headers: { "content-type": "application/json" } });
    },
  });
  t.after(() => runtime.close());
  const sha = (id) => runtime.catalog.entry(id).contract_sha256;
  const read = async () => operationHandlers.operation_call(runtime, { id: "fabric/365", operation_sha256: sha("fabric/365"), input: { "path:workspaceId": workspaceA, "path:itemId": item }, select: ["response:definition.parts[].path"] }, signal);
  const compose = async (from_result, input = {}) => operationHandlers.operation_compose(runtime, {
    id: "fabric/344", operation_sha256: sha("fabric/344"), input: { "path:workspaceId": workspaceB, "body:displayName": "Sales copy", "body:type": "Report", ...input }, from_result,
  }, signal);
  const whole = (result) => ({ "body:definition.format": { result, path: "response:definition.format" }, "body:definition.parts": { result, path: "response:definition.parts" } });
  return { runtime, state, read, compose, whole };
}

function shown(text) {
  return { bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") };
}

test("a read that selects only part paths returns a result handle and no payload", async (t) => {
  const { state, read } = await setup(t);
  const reply = await read();
  assert.match(reply.result, /^[a-f0-9]{64}$/u);
  assert.deepEqual(reply.response.data, { definition: { parts: [{ path: "definition.pbir" }, { path: "report.json" }] } });
  for (const entry of state.definition.parts) assert.equal(JSON.stringify(reply).includes(entry.payload), false);
});

test("a body filled from a saved response is reviewed by path, size and SHA-256, and sent unchanged", async (t) => {
  const { state, read, compose, whole, runtime } = await setup(t);
  const { result } = await read();
  const composed = await compose(whole(result));
  assert.equal(composed.error, undefined);
  assert.deepEqual(composed.request.body, {
    displayName: "Sales copy", type: "Report",
    definition: { format: "PBIR-Legacy", parts: state.definition.parts.map((entry) => ({ path: entry.path, payload: shown(entry.payload), payloadType: entry.payloadType })) },
  });
  for (const entry of state.definition.parts) {
    assert.ok(Buffer.byteLength(entry.payload) > limits.display_max_text_bytes);
    assert.equal(JSON.stringify(composed).includes(entry.payload), false);
  }
  const sent = await operationHandlers.operation_send(runtime, { digest: composed.digest }, signal);
  assert.equal(sent.error, undefined);
  assert.equal(state.sent.length, 1);
  assert.ok(state.sent[0].url.includes(workspaceB));
  assert.deepEqual(state.sent[0].body, { displayName: "Sales copy", type: "Report", definition: state.definition });
});

test("the same content through two handles gives the same reviewed request", async (t) => {
  const { read, compose, whole } = await setup(t);
  const first = await read();
  const second = await read();
  assert.notEqual(first.result, second.result);
  assert.deepEqual((await compose(whole(first.result))).request, (await compose(whole(second.result))).request);
});

test("a handle from another account is refused", async (t) => {
  const { state, read, compose, whole } = await setup(t);
  const { result } = await read();
  state.account = "someone-else";
  const refused = await compose(whole(result));
  assert.equal(refused.error.code, "result_unknown_or_expired");
  assert.equal(refused.request, undefined);
  state.account = "tester";
  assert.equal((await compose(whole(result))).error, undefined);
});

test("a saved value that does not fit the input's declared shape is refused", async (t) => {
  const { read, compose } = await setup(t);
  const { result } = await read();
  const refused = await compose({ "body:definition.parts": { result, path: "response:definition.format" } });
  assert.equal(refused.error.code, "compose_refused");
  assert.deepEqual(refused.violations.map((violation) => [violation.key, violation.code]), [["body:definition.parts", "wrong_type"]]);
});

test("a definition over the request size limit stops with the size and the limit", async (t) => {
  const { state, read, compose, whole } = await setup(t, limits.max_value_bytes);
  const { result } = await read();
  const refused = await compose(whole(result));
  assert.equal(refused.error.code, "compose_refused");
  const violation = refused.violations.find((entry) => entry.key === "body:definition.parts" && entry.bound === "max_value_bytes");
  assert.equal(violation.code, "constraint_violated");
  assert.equal(violation.limit, limits.max_value_bytes);
  assert.ok(violation.actual > limits.max_value_bytes);
  assert.equal(JSON.stringify(refused).includes(state.definition.parts[0].payload), false);
});

test("a reference is refused when its slot is given twice, is not a body input, or its path is not a path of the saved response", async (t) => {
  const { read, compose } = await setup(t);
  const { result } = await read();
  const refusal = async (from_result, input) => { const reply = await compose(from_result, input); return [reply.error.code, reply.message ?? reply.error.message]; };
  assert.deepEqual(await refusal({ "body:definition.format": { result, path: "response:definition.format" } }, { "body:definition.format": "PBIR" }), ["result_reference_invalid", references.slot_twice]);
  assert.deepEqual(await refusal({ "path:workspaceId": { result, path: "response:definition.format" } }), ["result_reference_invalid", references.not_body]);
  assert.deepEqual(await refusal({ "body:definition.parts": { result, path: "response:definition.parts[].payload" } }), ["result_reference_invalid", references.path]);
  assert.deepEqual(await refusal({ "body:definition.parts": { result, path: "response:definition.other" } }), ["result_reference_invalid", references.path]);
  assert.deepEqual(await refusal({ "body:definition.parts": { result } }), ["result_reference_invalid", references.form]);
});

const member = (name, required, kind, extra = {}) => ({ member: name, required, kind, basis: "rule:test", ...extra });
const valueSources = {
  365: { members: [member("path_parameters:workspaceId", true, "person"), member("path_parameters:itemId", true, "person")] },
  344: {
    members: [
      member("path_parameters:workspaceId", true, "person"), member("body:displayName", true, "person"), member("body:type", true, "person"), member("body:definition.format", false, "option"),
      member("body:definition.parts[].path", false, "person"), member("body:definition.parts[].payload", false, "person"), member("body:definition.parts[].payloadType", false, "fixed_values", { source: { enum_ref: 272 } }),
    ],
    content: [{ input: "body:definition", handed_over_by: [{ operation: "fabric/365", returns: "response:definition" }] }],
  },
};

async function planned(t) {
  const made = await setup(t, 30000, async (root) => {
    for (const [id, entry] of Object.entries(valueSources)) {
      await write(root, `fabric/${id}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: "Fabric", spotultra_id: id, rules: "value-source-rules.json", ...entry });
      await write(root, `fabric/${id}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: id, members: [] });
    }
  });
  const said = "copy the Sales report from workspace A to workspace B as Sales copy";
  const stated = (value) => ({ from: "person", said, value });
  const request = {
    goal: { operations: ["fabric/365", "fabric/344"], need: { said } },
    answers: { "g1/path_parameters:workspaceId": stated(workspaceA), "g1/path_parameters:itemId": stated(item), "g2/path_parameters:workspaceId": stated(workspaceB), "g2/body:displayName": stated("Sales copy"), "g2/body:type": stated("Report") },
  };
  return { ...made, request };
}

test("a plan that reads a definition and then creates an item is runnable and proposes the definition", async (t) => {
  const { runtime, request } = await planned(t);
  const plan = await operationHandlers.operation_plan(runtime, request, signal);
  assert.deepEqual([plan.questions, plan.blocked], [[], []]);
  assert.equal(plan.runnable, true);
  assert.deepEqual(plan.proposed.map((entry) => [entry.ref, entry.step, entry.returns]), [["g2/body:definition", "g1", "response:definition"]]);
});

test("the run fills the definition, shows each part by path, size and SHA-256 in one confirmation, and sends it unchanged after agreement", async (t) => {
  const { runtime, request, state } = await planned(t);
  const plan = await operationHandlers.operation_plan(runtime, request, signal);
  const pending = await operationHandlers.operation_run(runtime, { plan_sha256: plan.plan_sha256, ...request }, signal);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(state.sent.length, 0);
  assert.deepEqual(pending.confirmation.writes.map((entry) => entry.step), ["g2"]);
  assert.equal(pending.result, undefined);
  const read = await operationHandlers.operation_run(runtime, { run_id: pending.run_id, read: { step: "g1" } }, signal);
  assert.deepEqual(read.results.map((entry) => [entry.outcome, entry.result]), [["completed", null]]);
  const shownRequest = pending.confirmation.writes[0].shown[0];
  assert.ok(shownRequest.url.includes(workspaceB));
  assert.deepEqual(shownRequest.body.definition.parts, state.definition.parts.map((entry) => ({ path: entry.path, payload: shown(entry.payload), payloadType: entry.payloadType })));
  for (const entry of state.definition.parts) assert.equal(JSON.stringify(pending).includes(entry.payload), false);
  const done = await operationHandlers.operation_run(runtime, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed");
  assert.deepEqual(state.sent.map((entry) => entry.body), [{ displayName: "Sales copy", type: "Report", definition: state.definition }]);
  for (const entry of state.definition.parts) assert.equal(JSON.stringify(done).includes(entry.payload), false);
});

const refresh = {
  document: "operation-contract", plane: "Fabric", spotultra_id: "900", operation: "Things_Refresh", method: "POST", path: "/v1/workspaces/{workspaceId}/refreshes", host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  path_parameters: { members: [{ name: "workspaceId", type: "string", required: true, format: "uuid" }] },
  body: { required: false, root: { type: "object" }, additional_properties_allowed: false, members: [{ name: "notifyOption", type: "string", required: true }, { name: "retryCount", type: "integer", required: false }] },
  response: { variants: [{ status: 202, lifecycle: { kind: "accepted_untrackable" } }] },
};

async function withRefresh(t) {
  return setup(t, 30000, async (root) => {
    await write(root, "index.json", { ids: { fabric: Object.fromEntries(["365", "344", "900"].map((id) => [id, { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" }])) } });
    await write(root, "fabric/900/operation-contract/operation-contract.json", refresh);
    await write(root, "fabric/900/what-it-does.md", "---\ncapability: things/thing/Things_Refresh\npath: /v1/workspaces/{workspaceId}/refreshes\n---\n\n## What it does\n\nThings_Refresh.\n");
    await write(root, "fabric/900/search-terms.md", "## Search terms\n\n1. Things_Refresh\n");
    await write(root, "fabric/900/operation-contract/operation-contract-value-source.json", { document: shape.documents.operation, plane: "Fabric", spotultra_id: "900", rules: "value-source-rules.json", members: [member("path_parameters:workspaceId", true, "person"), member("body:notifyOption", false, "person"), member("body:retryCount", false, "option")] });
    await write(root, "fabric/900/operation-contract/operation-contract-value-directory.json", { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: "900", members: [] });
  });
}

test("a required member of an optional body is demanded only when a body is sent, and the form says so", async (t) => {
  const { runtime } = await withRefresh(t);
  const sha = runtime.catalog.entry("fabric/900").contract_sha256;
  const compose = (input) => operationHandlers.operation_compose(runtime, { id: "fabric/900", operation_sha256: sha, input: { "path:workspaceId": workspaceA, ...input } }, signal);
  const bare = await compose({});
  assert.equal(bare.error, undefined);
  assert.equal(bare.request.body ?? null, null);
  const full = await compose({ "body:notifyOption": "NoNotification" });
  assert.deepEqual(full.request.body, { notifyOption: "NoNotification" });
  const partial = await compose({ "body:retryCount": 2 });
  assert.match(JSON.stringify(partial), /"key":"body:notifyOption","path":"notifyOption","code":"missing_required"/u);
  assert.equal(partial.request, undefined);
  const form = await operationHandlers.operation_form(runtime, { id: "fabric/900" }, signal);
  const slot = form.slots.find((entry) => entry.key === "body:notifyOption");
  assert.deepEqual([slot.required, slot.required_when_body_sent], [false, true]);
  assert.equal(form.slots.find((entry) => entry.key === "body:retryCount").required_when_body_sent, undefined);
  const said = "refresh the things in workspace A";
  const request = { goal: { operations: ["fabric/900"], need: { said } }, answers: { "g1/path_parameters:workspaceId": { from: "person", said, value: workspaceA } } };
  const plan = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(plan.runnable, true);
  const pending = await operationHandlers.operation_run(runtime, { plan_sha256: plan.plan_sha256, ...request }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.equal(pending.confirmation.writes[0].shown[0].body ?? null, null);
});

test("a stated value that the input's contract cannot take is refused when the plan is made, naming what is wrong", async (t) => {
  const { runtime, request } = await planned(t);
  const wrong = { ...request, answers: { ...request.answers, "g2/path_parameters:workspaceId": { from: "person", said: "copy it to the workspace named Finance", value: "Finance" } } };
  const refused = await operationHandlers.operation_plan(runtime, wrong, signal).then((reply) => reply, (error) => error);
  assert.equal(refused.code ?? refused.error?.code, "answer_form_invalid");
  assert.match(refused.message ?? refused.error?.message, /g2\/path_parameters:workspaceId does not fit that input: the value "Finance" cannot be sent for this input: it is not in the format the input takes \(uuid\)\./u);
  const fine = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(fine.runnable, true);
});
