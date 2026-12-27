import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { writeFixtureOperation, writeCorpusFile as write } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "./support/runtime.mjs";
import { operationHandlers } from "../dist/src/server/operations.js";
import { executionConfig, sourcesConfig } from "@spotultra/server-core";
import references from "../../../server-core/config/execution/executor/references.json" with { type: "json" };
import { settledRun, writeRows } from "./support/runs.mjs";
import { formOf, inputEntries, planOf, rowsOf } from "./support/plan-groups.mjs";
import { expandedForm } from "./support/form-replies.mjs";
import { refusedRef } from "./support/refusals.mjs";

const shape = sourcesConfig.shape;
const settings = executionConfig.settings;
const limits = settings.limits.requests;
const tenant = "11111111-2222-4333-8444-555555555555";
const workspaceA = "aaaaaaaa-0000-4000-8000-000000000001";
const workspaceB = "bbbbbbbb-0000-4000-8000-000000000002";
const item = "cccccccc-0000-4000-8000-000000000003";
const signal = new AbortController().signal;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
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
      { name: "cover", type: "string", required: false }, { name: "coverType", type: "string", required: false, enum_ref: 272 },
      { name: "attachments", type: "array", required: false, items: { type: "object", members: [{ name: "content", type: "string", required: true }, { name: "contentType", type: "string", required: true, enum_ref: 272 }] } },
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

async function setup(t, largest = 30000, extend = async () => {}) {
  const root = await mkdtemp(join(tmpdir(), "content-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "content-downloads-"));
  const dataRoot = await mkdtemp(join(tmpdir(), "content-data-"));
  const data = join(dataRoot, "files");
  await mkdir(data);
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true }), rm(dataRoot, { recursive: true, force: true })]));
  await write(root, "index.json", { ids: { fabric: { 365: { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" }, 344: { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" } } } });
  for (const document of [producer, consumer]) {
    const id = document.spotultra_id;
    await writeFixtureOperation(root, `fabric/${id}`, document);
    await write(root, `fabric/${id}/what-it-does.md`, `---\ncapability: items/item/${document.operation}\npath: ${document.path}\n---\n\n## What it does\n\n${document.operation}.\n`);
    await write(root, `fabric/${id}/search-terms.md`, `## Search terms\n\n1. ${document.operation}\n`);
  }
  await extend(root);
  await copyServiceDiagnostics(root);
  await write(root, sourcesConfig.layout.rules_file, rules);
  await write(root, "enum/23/enum.json", { id: 23, type: "string", closed: false, values: ["InlineBase64"] });
  await write(root, "enum/272/enum.json", { id: 272, type: "string", closed: true, values: ["InlineBase64"] });
  const state = { account: "tester", sent: [], definition: definition(largest) };
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, files_root: data, invocation: async () => ({ tenant_id: tenant, account_id: state.account }), credentials: { acquire: async () => "test-token" },
    fetch: async (url, init) => {
      if (new URL(String(url)).pathname.endsWith("/getDefinition")) return new Response(JSON.stringify({ definition: state.definition }), { status: 200, headers: { "content-type": "application/json" } });
      const text = await new Response(init.body).text();
      state.sent.push({ url: String(url), body: text === "" ? null : JSON.parse(text), length: new Headers(init.headers).get("content-length") });
      if (new URL(String(url)).pathname.endsWith("/refreshes")) return new Response(null, { status: 202 });
      return new Response(JSON.stringify({ id: "new-item" }), { status: 201, headers: { "content-type": "application/json" } });
    },
  });
  t.after(() => runtime.close());
  const read = async () => operationHandlers.operation_call(runtime, { id: "fabric/365", input: { "path:workspaceId": workspaceA, "path:itemId": item }, select: ["response:definition.parts[].path"] }, signal);
  const call = async (from_result, input = {}) => operationHandlers.operation_call(runtime, {
    id: "fabric/344", input: { "path:workspaceId": workspaceB, "body:displayName": "Sales copy", "body:type": "Report", ...input }, from_result,
  }, signal);
  const whole = (result) => ({ "body:definition.format": { result, path: "response:definition.format" }, "body:definition.parts": { result, path: "response:definition.parts" } });
  return { runtime, state, read, call, whole, data, dataRoot, root };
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

test("a body filled from a saved response is sent unchanged, and the reply never echoes it", async (t) => {
  const { state, read, call, whole } = await setup(t);
  const { result } = await read();
  const sent = await call(whole(result));
  assert.equal(sent.error, undefined);
  for (const entry of state.definition.parts) {
    assert.ok(Buffer.byteLength(entry.payload) > limits.display_max_text_bytes);
    assert.equal(JSON.stringify(sent).includes(entry.payload), false);
  }
  assert.equal(state.sent.length, 1);
  assert.ok(state.sent[0].url.includes(workspaceB));
  assert.deepEqual(state.sent[0].body, { displayName: "Sales copy", type: "Report", definition: state.definition });
});

test("a write is refused, and nothing is sent, if its operation contract changed after its operation_sha256 was read", async (t) => {
  const { state, read, call, whole, root } = await setup(t);
  const { result } = await read();
  await write(root, "fabric/344/operation-contract/operation-contract.json", { ...consumer, path: "/v1/changed" });
  const refused = await call(whole(result));
  assert.equal(refused.error?.code, "operation_contract_changed");
  assert.equal(refused.requests_attempted, 0);
  assert.equal(state.sent.length, 0);
});

test("the same content through two handles gives the same sent request", async (t) => {
  const { state, read, call, whole } = await setup(t);
  const first = await read();
  const second = await read();
  assert.notEqual(first.result, second.result);
  await call(whole(first.result));
  await call(whole(second.result));
  assert.equal(state.sent.length, 2);
  assert.deepEqual(state.sent[1], state.sent[0]);
});

test("a handle from another account is refused", async (t) => {
  const { state, read, call, whole } = await setup(t);
  const { result } = await read();
  state.account = "someone-else";
  const refused = await call(whole(result));
  assert.equal(refused.error.code, "result_unknown_or_expired");
  assert.equal(state.sent.length, 0);
  state.account = "tester";
  assert.equal((await call(whole(result))).error, undefined);
  assert.equal(state.sent.length, 1);
});

test("a saved value that does not fit the input's declared shape is refused", async (t) => {
  const { state, read, call } = await setup(t);
  const { result } = await read();
  const refused = await call({ "body:definition.parts": { result, path: "response:definition.format" } });
  assert.equal(refused.error.code, "compose_refused");
  assert.deepEqual(refused.violations.map((violation) => [violation.key, violation.code]), [["body:definition.parts", "wrong_type"]]);
  assert.equal(state.sent.length, 0);
});

test("a definition past the former 1 MiB request limit is sent whole", async (t) => {
  const { state, read, call, whole } = await setup(t, 2 * 1048576);
  const { result } = await read();
  const sent = await call(whole(result));
  assert.equal(sent.error, undefined);
  assert.equal(JSON.stringify(sent).includes(state.definition.parts[1].payload), false);
  assert.equal(Object.hasOwn(limits, "max_value_bytes"), false);
  assert.deepEqual(state.sent[0].body.definition, state.definition);
});

test("a reference is refused when its slot is given twice, is not a body input, or its path is not a path of the saved response", async (t) => {
  const { read, call } = await setup(t);
  const { result } = await read();
  const refusal = async (from_result, input) => { const reply = await call(from_result, input); return [reply.error.code, reply.message ?? reply.error.message]; };
  assert.deepEqual(await refusal({ "body:definition.format": { result, path: "response:definition.format" } }, { "body:definition.format": "PBIR" }), ["result_reference_invalid", references.slot_twice]);
  assert.deepEqual(await refusal({ "path:workspaceId": { result, path: "response:definition.format" } }), ["result_reference_invalid", references.not_body]);
  assert.deepEqual(await refusal({ "body:definition.parts": { result, path: "response:definition.parts[].payload" } }), ["result_reference_invalid", references.path]);
  assert.deepEqual(await refusal({ "body:definition.parts": { result, path: "response:definition.other" } }), ["result_reference_invalid", references.path]);
  assert.deepEqual(await refusal({ "body:definition.parts": { result } }), ["result_reference_invalid", references.form]);
});

const member = (name, required, kind, extra = {}) => ({ member: name, required, kind, basis: "rule:test", ...(required || kind === "runtime" ? {} : { if_omitted: { documented: false, basis: "rule:test" } }), ...extra });
const encodedBy = (sibling) => ({ as: "base64", when: { member: sibling, values: ["InlineBase64"] } });
const valueSources = {
  365: { members: [member("path_parameters:workspaceId", true, "person"), member("path_parameters:itemId", true, "person")] },
  344: {
    members: [
      member("path_parameters:workspaceId", true, "person"), member("body:displayName", true, "person"), member("body:type", true, "person"), member("body:definition.format", false, "option"),
      member("body:definition.parts[].path", false, "person"), member("body:definition.parts[].payload", false, "person", { encoded: encodedBy("body:definition.parts[].payloadType") }), member("body:definition.parts[].payloadType", false, "fixed_values", { source: { enum_ref: 272 } }),
      member("body:cover", false, "person", { encoded: encodedBy("body:coverType") }), member("body:coverType", false, "fixed_values", { source: { enum_ref: 272 } }),
      member("body:attachments[].content", false, "person", { encoded: encodedBy("body:attachments[].contentType") }), member("body:attachments[].contentType", false, "fixed_values", { source: { enum_ref: 272 } }),
    ],
    content: [{ input: "body:definition", handed_over_by: [{ operation: "fabric/365", returns: "response:definition" }] }],
  },
};

async function withSources(root) {
  for (const [id, entry] of Object.entries(valueSources)) {
    await write(root, `fabric/${id}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: "Fabric", spotultra_id: id, rules: "value-source-rules.json", ...entry });
    await write(root, `fabric/${id}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: id, members: [] });
  }
}

async function planned(t) {
  const made = await setup(t, 30000, withSources);
  const stated = (value) => ({ value });
  const request = {
    goal: { operations: ["fabric/365", "fabric/344"] },
    answers: { "g1/path_parameters:workspaceId": stated(workspaceA), "g1/path_parameters:itemId": stated(item), "g2/path_parameters:workspaceId": stated(workspaceB), "g2/body:displayName": stated("Sales copy"), "g2/body:type": stated("Report") },
  };
  return { ...made, request };
}

test("a plan that reads a definition and then creates an item is runnable and proposes the definition", async (t) => {
  const { runtime, request } = await planned(t);
  const plan = await operationHandlers.operation_plan(runtime, request, signal);
  assert.deepEqual([plan.questions, plan.blocked, plan.proposed], [undefined, undefined, undefined]);
  assert.equal(plan.runnable, true);
  assert.deepEqual((await planOf(runtime, request)).proposed.map((entry) => [entry.ref, entry.step]), [["g2/body:definition", "g1"]]);
});

test("the run fills the definition, shows each part by path, size and SHA-256 in one confirmation, and sends it unchanged after agreement", async (t) => {
  const { runtime, request, state } = await planned(t);
  await operationHandlers.operation_plan(runtime, request, signal);
  const pending = await settledRun(runtime, { ...request }, signal);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(state.sent.length, 0);
  assert.deepEqual(writeRows(pending).map((entry) => entry.operation), ["fabric/344"]);
  assert.equal(pending.result, undefined);
  const read = await settledRun(runtime, { run_id: pending.run_id, read: { step: "g1" } }, signal);
  assert.deepEqual(read.results.map((entry) => [entry.outcome, entry.result]), [["completed", null]]);
  const [shownRequest] = writeRows(pending);
  assert.ok(shownRequest.url.includes(workspaceB));
  assert.deepEqual(shownRequest.body.definition.parts, state.definition.parts.map((entry) => ({ path: entry.path, payload: shown(entry.payload), payloadType: entry.payloadType })));
  for (const entry of state.definition.parts) assert.equal(JSON.stringify(pending).includes(entry.payload), false);
  const done = await settledRun(runtime, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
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
    await writeFixtureOperation(root, "fabric/900", refresh);
    await write(root, "fabric/900/what-it-does.md", "---\ncapability: things/thing/Things_Refresh\npath: /v1/workspaces/{workspaceId}/refreshes\n---\n\n## What it does\n\nThings_Refresh.\n");
    await write(root, "fabric/900/search-terms.md", "## Search terms\n\n1. Things_Refresh\n");
    await write(root, "fabric/900/operation-contract/operation-contract-value-source.json", { document: shape.documents.operation, plane: "Fabric", spotultra_id: "900", rules: "value-source-rules.json", members: [member("path_parameters:workspaceId", true, "person"), member("body:notifyOption", false, "person"), member("body:retryCount", false, "option")] });
    await write(root, "fabric/900/operation-contract/operation-contract-value-directory.json", { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: "900", members: [] });
  });
}

test("a required member of an optional body is demanded only when a body is sent, and the form says so", async (t) => {
  const { runtime, state } = await withRefresh(t);
  const call = (input) => operationHandlers.operation_call(runtime, { id: "fabric/900", input: { "path:workspaceId": workspaceA, ...input } }, signal);
  const bare = await call({});
  assert.equal(bare.error, undefined, JSON.stringify(bare));
  const full = await call({ "body:notifyOption": "NoNotification" });
  assert.equal(full.error, undefined, JSON.stringify(full));
  assert.deepEqual(state.sent.map((entry) => entry.body), [null, { notifyOption: "NoNotification" }]);
  const partial = await call({ "body:retryCount": 2 });
  assert.match(JSON.stringify(partial), /"key":"body:notifyOption","path":"notifyOption","code":"missing_required"/u);
  assert.equal(state.sent.length, 2);
  const form = expandedForm(await operationHandlers.operation_form(runtime, { id: "fabric/900" }, signal));
  const slot = form.slots.find((entry) => entry.key === "body:notifyOption");
  assert.deepEqual([slot.required, slot.required_when_body_sent], [false, true]);
  assert.equal(form.slots.find((entry) => entry.key === "body:retryCount").required_when_body_sent, undefined);
  const request = { goal: { operations: ["fabric/900"] }, answers: { "g1/path_parameters:workspaceId": { value: workspaceA } } };
  const plan = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(plan.runnable, true);
  const pending = await settledRun(runtime, { ...request }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.equal(writeRows(pending)[0].body ?? null, null);
});

test("a stated value that the input's contract cannot take is refused when the plan is made, naming what is wrong", async (t) => {
  const { runtime, request } = await planned(t);
  const wrong = { ...request, answers: { ...request.answers, "g2/path_parameters:workspaceId": { value: "Finance" } } };
  const refused = await operationHandlers.operation_plan(runtime, wrong, signal).then((reply) => reply, (error) => error);
  assert.equal(refused.code ?? refused.error?.code, "answers_refused");
  assert.equal(refusedRef(refused), "g2/path_parameters:workspaceId");
  assert.match(refused.message, /: the value "Finance" cannot be sent for this input: it is not in the format the input takes \(uuid\)\./u);
  const fine = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(fine.runnable, true);
});

async function withFormat(t) {
  const made = await setup(t, 30000, async (root) => {
    await write(root, "fabric/365/operation-contract/operation-contract.json", { ...producer, query_parameters: { members: [{ name: "format", type: "string", required: false }] } });
    const sources = {
      365: { members: [...valueSources[365].members, member("query_parameters:format", false, "option")] },
      344: { ...valueSources[344], content: [{ input: "body:definition", handed_over_by: [{ operation: "fabric/365", returns: "response:definition", carries: [{ input: "body:definition.format", from_producer: "query_parameters:format" }] }] }] },
    };
    for (const [id, entry] of Object.entries(sources)) {
      await write(root, `fabric/${id}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: "Fabric", spotultra_id: id, rules: "value-source-rules.json", ...entry });
      await write(root, `fabric/${id}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: id, members: [] });
    }
  });
  const stated = (value) => ({ value });
  const request = {
    goal: { operations: ["fabric/365", "fabric/344"] },
    answers: { "g1/path_parameters:workspaceId": stated(workspaceA), "g1/path_parameters:itemId": stated(item), "g1/query_parameters:format": stated("ipynb"), "g2/path_parameters:workspaceId": stated(workspaceB), "g2/body:displayName": stated("Sales copy"), "g2/body:type": stated("Notebook") },
  };
  return { ...made, request };
}

test("the format the read was asked for is carried into the copied definition when the read's response does not return it", async (t) => {
  const { runtime, request, state } = await withFormat(t);
  state.definition = { parts: state.definition.parts };
  const plan = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
  const pending = await settledRun(runtime, { ...request }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.equal(writeRows(pending)[0].body.definition.format, "ipynb");
  const done = await settledRun(runtime, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed");
  assert.deepEqual(state.sent.map((entry) => entry.body.definition), [{ format: "ipynb", parts: state.definition.parts }]);
});

test("a format the read returned is never replaced by the one it was asked for, and nothing is added when the read was not asked for one", async (t) => {
  const returned = await withFormat(t);
  await operationHandlers.operation_plan(returned.runtime, returned.request, signal);
  const pending = await settledRun(returned.runtime, { ...returned.request }, signal);
  assert.equal(writeRows(pending)[0].body.definition.format, "PBIR-Legacy");
  const plain = await withFormat(t);
  plain.state.definition = { parts: plain.state.definition.parts };
  const { "g1/query_parameters:format": _format, ...answers } = plain.request.answers;
  const request = { ...plain.request, answers };
  await operationHandlers.operation_plan(plain.runtime, request, signal);
  const waiting = await settledRun(plain.runtime, { ...request }, signal);
  assert.equal(writeRows(waiting)[0].body.definition.format, undefined);
});

const notebook = JSON.stringify({ nbformat: 4, cells: [{ cell_type: "code", source: ["print('x')".repeat(40)] }] });
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const partsFrom = (file) => ({ "body:definition.parts": [{ path: "notebook-content.ipynb", payloadType: "InlineBase64", payload: { file } }] });

test("a body input is filled from a file in the default folder for files to send, encoded as the corpus says for the input, sent, and never echoed", async (t) => {
  const { runtime, state, data } = await setup(t, 30000, withSources);
  await write(data, "notebooks/big.ipynb", notebook);
  const sent = await operationHandlers.operation_call(runtime, { id: "fabric/344", input: { "path:workspaceId": workspaceB, "body:displayName": "Big", "body:type": "Notebook" }, from_file: partsFrom("notebooks/big.ipynb") }, signal);
  assert.equal(sent.error, undefined, JSON.stringify(sent));
  const encoded = Buffer.from(notebook).toString("base64");
  assert.equal(JSON.stringify(sent).includes(encoded), false);
  assert.equal(JSON.stringify(sent).includes("print('x')"), false);
  assert.deepEqual(state.sent.map((entry) => entry.body.definition.parts), [[{ path: "notebook-content.ipynb", payloadType: "InlineBase64", payload: encoded }]]);
  const absolute = await operationHandlers.operation_call(runtime, { id: "fabric/344", input: { "path:workspaceId": workspaceB, "body:type": "Notebook" }, from_file: { "body:displayName": { file: join(data, "notebooks/big.ipynb") } } }, signal);
  assert.equal(absolute.error, undefined, JSON.stringify(absolute));
  assert.equal(state.sent[1].body.displayName, notebook);
});

test("a text file is streamed into the request as text, escaped as the request needs, whatever characters it holds and wherever a piece of it ends", async (t) => {
  const { runtime, state, data } = await setup(t, 30000, withSources);
  const line = "é \"quoted\" \\ back\tslash 𝄞 \u0001 end\r\n";
  for (const text of ["", line, "x" + line.repeat(9000), line.repeat(70000)]) {
    await write(data, "long.txt", text);
    const sent = await operationHandlers.operation_call(runtime, { id: "fabric/344", input: { "path:workspaceId": workspaceB, "body:type": "Notebook" }, from_file: { "body:displayName": { file: "long.txt" } } }, signal);
    assert.equal(sent.error, undefined, JSON.stringify(sent.error));
    assert.equal(state.sent.at(-1).body.displayName, text);
    assert.equal(state.sent.at(-1).length, String(Buffer.byteLength(JSON.stringify(state.sent.at(-1).body))));
  }
});

test("a file is written as base64 wherever the corpus says a sibling states it: a top-level input, an element of another array, and as text when the sibling says nothing", async (t) => {
  const { runtime, state, data } = await setup(t, 30000, withSources);
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x41]);
  await writeFile(join(data, "cover.bin"), bytes);
  await write(data, "note.txt", "plain words");
  const call = (input, from_file) => operationHandlers.operation_call(runtime, { id: "fabric/344", input: { "path:workspaceId": workspaceB, "body:displayName": "Big", "body:type": "Notebook", ...input }, from_file }, signal);
  const encoded = bytes.toString("base64");
  const top = await call({ "body:coverType": "InlineBase64" }, { "body:cover": { file: "cover.bin" } });
  assert.equal(top.error, undefined, JSON.stringify(top));
  assert.equal(state.sent[0].body.cover, encoded);
  await call({}, { "body:attachments": [{ contentType: "InlineBase64", content: { file: "cover.bin" } }, { contentType: "InlineBase64", content: { file: "note.txt" } }] });
  assert.deepEqual(state.sent[1].body.attachments.map((entry) => entry.content), [encoded, Buffer.from("plain words").toString("base64")]);
  await call({}, { "body:cover": { file: "note.txt" } });
  assert.equal(state.sent[2].body.cover, "plain words");
  const unmarkedBytes = await call({}, { "body:cover": { file: "cover.bin" } });
  assert.match(unmarkedBytes.message ?? unmarkedBytes.error?.message, /not valid UTF-8 text/u);
  assert.equal(state.sent.length, 3);
});

test("without the corpus's value sources for the operation, a file for a text input is refused, because its encoding is not known", async (t) => {
  const { runtime, state, data } = await setup(t);
  await write(data, "notebooks/big.ipynb", notebook);
  const reply = await operationHandlers.operation_call(runtime, { id: "fabric/344", input: { "path:workspaceId": workspaceB, "body:displayName": "Big", "body:type": "Notebook" }, from_file: partsFrom("notebooks/big.ipynb") }, signal);
  assert.equal(reply.error?.code, "file_reference_invalid");
  assert.match(reply.message ?? reply.error?.message, /value sources, which are unavailable for this operation/u);
  assert.equal(state.sent.length, 0);
});

test("a file outside the default folder is sent by its full path, a parent folder or a link, and a reference that is not to a file is refused with a readable reason", async (t) => {
  const { runtime, state, data } = await setup(t, 30000, withSources);
  const outside = await mkdtemp(join(tmpdir(), "content-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await write(outside, "notes.txt", "notes to send");
  await write(data, "inside.txt", "fine");
  await mkdir(join(data, "folder"));
  await symlink(join(outside, "notes.txt"), join(data, "link.txt"));
  await symlink(outside, join(data, "linked-folder"));
  await writeFile(join(data, "bytes.bin"), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
  const refusal = async (from_file, input = {}) => {
    const reply = await operationHandlers.operation_call(runtime, { id: "fabric/344", input: { "path:workspaceId": workspaceB, "body:displayName": "Big", "body:type": "Notebook", ...input }, from_file }, signal);
    return [reply.error?.code, reply.message ?? reply.error?.message];
  };
  const outsideReferences = [join(outside, "notes.txt"), "../../" + basename(outside) + "/notes.txt", "link.txt", "linked-folder/notes.txt"];
  for (const file of outsideReferences) assert.deepEqual(await refusal(partsFrom(file)), [undefined, undefined], file);
  assert.deepEqual(state.sent.map((entry) => entry.body.definition.parts[0].payload), outsideReferences.map(() => Buffer.from("notes to send").toString("base64")));
  assert.match((await refusal(partsFrom("absent.ipynb")))[1], /absent\.ipynb does not exist/u);
  assert.match((await refusal(partsFrom("folder")))[1], /names a folder/u);
  assert.match((await refusal({ "body:displayName": { file: "inside.txt" } }))[1], /given more than once/u);
  assert.match((await refusal({ "path:workspaceId": { file: "inside.txt" } }))[1], /Only a request-body input/u);
  assert.match((await refusal({ "body:definition.format": "ipynb" }))[1], /must hold at least one such reference/u);
  assert.match((await refusal({ "body:definition.format": { file: "bytes.bin" } }))[1], /not valid UTF-8 text/u);
  assert.equal(state.sent.length, outsideReferences.length);
});

async function withSecretAttachment(root) {
  const members = consumer.body.members.map((member) => member.name === "attachments" ? { ...member, items: { ...member.items, members: [...member.items.members, { name: "secret", type: "string", required: false, sensitivity: { kind: "credential", when: "always" } }] } } : member);
  await writeFixtureOperation(root, "fabric/344", { ...consumer, body: { ...consumer.body, members } });
}

test("a value read from a JSON file meets the refusals of the same value written in the call: an unknown member, a value that is not allowed and a secret", async (t) => {
  const { runtime, state, data } = await setup(t, 30000, withSecretAttachment);
  const attachment = { content: "words", contentType: "InlineBase64" };
  const call = (input, from_file) => operationHandlers.operation_call(runtime, { id: "fabric/344", input: { "path:workspaceId": workspaceB, "body:displayName": "Big", "body:type": "Notebook", ...input }, ...from_file }, signal);
  for (const [code, value] of [["unknown_member", { ...attachment, extra: 1 }], ["value_not_permitted", { ...attachment, contentType: "Other" }], ["secret_refused", { ...attachment, secret: "never-echoed" }]]) {
    await write(data, "attachments.json", JSON.stringify([value]));
    const written = await call({ "body:attachments": [value] });
    const filed = await call({}, { from_file: { "body:attachments": { file: "attachments.json" } } });
    assert.deepEqual(filed.violations.map((violation) => violation.code), [code]);
    assert.deepEqual([filed.violations, filed.error, filed.guidance], [written.violations, written.error, written.guidance]);
    assert.equal(JSON.stringify(filed).includes("never-echoed"), false);
  }
  assert.equal(state.sent.length, 0);
});

test("a file for a list is read as JSON with or without a byte-order mark, a reference written inside it is not followed, and one that is not JSON is refused without its content", async (t) => {
  const { runtime, state, data } = await setup(t);
  const call = (value) => operationHandlers.operation_call(runtime, { id: "fabric/344", input: { "path:workspaceId": workspaceB, "body:displayName": "Big", "body:type": "Notebook" }, from_file: { "body:attachments": value } }, signal);
  const list = [{ content: "words", contentType: "InlineBase64" }];
  await write(data, "marked.json", `\ufeff${JSON.stringify(list)}`);
  await write(data, "element.json", JSON.stringify(list[0]));
  for (const value of [{ file: "marked.json" }, [{ file: "element.json" }]]) assert.equal((await call(value)).error, undefined);
  assert.deepEqual(state.sent.map((entry) => entry.body.attachments), [list, list]);
  await write(data, "nested.json", JSON.stringify([{ content: { file: "element.json" }, contentType: "InlineBase64" }]));
  assert.deepEqual((await call({ file: "nested.json" })).violations.map((violation) => [violation.path, violation.code]), [["attachments[0].content", "wrong_type"]]);
  for (const content of ["", "private words", '[{"content":"private words"', Buffer.from([0x22, 0xff, 0x22])]) {
    await writeFile(join(data, "broken.json"), content);
    const reply = await call({ file: "broken.json" });
    assert.deepEqual([reply.error?.code, reply.message ?? reply.error?.message], ["file_reference_invalid", executionConfig.files.messages.not_json]);
    assert.equal(JSON.stringify(reply).includes("private"), false);
  }
  assert.equal(state.sent.length, 2);
});

test("a plan answer takes a file for a body input the person writes, and the confirmation shows it by path, size and SHA-256", async (t) => {
  const { runtime, state, data } = await planned(t);
  await write(data, "notebooks/big.ipynb", notebook);
  const stated = (value) => ({ value });
  const request = {
    goal: { operations: ["fabric/344"] },
    answers: {
      "g1/path_parameters:workspaceId": stated(workspaceB), "g1/body:displayName": stated("Big"), "g1/body:type": stated("Notebook"),
      "g1/body:definition.parts[].path": stated(["notebook-content.ipynb"]), "g1/body:definition.parts[].payloadType": stated("InlineBase64"),
      "g1/body:definition.parts[].payload": { file: "notebooks/big.ipynb" },
    },
  };
  const plan = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
  assert.deepEqual(inputEntries(await planOf(runtime, request)).find((entry) => entry.ref === "g1/body:definition.parts[].payload").binding, { kind: "file", path: "notebooks/big.ipynb" });
  const pending = await settledRun(runtime, { ...request }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  const encoded = Buffer.from(notebook).toString("base64");
  assert.deepEqual(writeRows(pending)[0].body.definition.parts, [{ path: "notebook-content.ipynb", payloadType: "InlineBase64", payload: { file: "notebooks/big.ipynb", bytes: encoded.length, sha256: sha256(encoded), file_bytes: Buffer.byteLength(notebook), file_sha256: sha256(notebook) } }]);
  assert.equal(JSON.stringify(pending).includes(encoded), false);
  const done = await settledRun(runtime, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed");
  assert.deepEqual(state.sent.map((entry) => entry.body.definition.parts[0].payload), [encoded]);
  assert.equal(JSON.stringify(done).includes(encoded), false);
  const elsewhere = await mkdtemp(join(tmpdir(), "content-elsewhere-"));
  t.after(() => rm(elsewhere, { recursive: true, force: true }));
  await write(elsewhere, "big.ipynb", notebook);
  const payloadFrom = (file) => ({ ...request, answers: { ...request.answers, "g1/body:definition.parts[].payload": { file } } });
  const full = join(elsewhere, "big.ipynb");
  assert.equal(writeRows(await settledRun(runtime, payloadFrom(full), signal))[0].body.definition.parts[0].payload.file, full);
  const absent = join(elsewhere, "absent.ipynb");
  const stopped = await settledRun(runtime, payloadFrom(absent), signal);
  assert.equal(stopped.error.code, "compose_refused");
  assert.ok(stopped.error.message.includes(`The file ${absent} does not exist.`), stopped.error.message);
  const asked = await operationHandlers.operation_plan(runtime, { goal: request.goal, answers: {} }, signal);
  assert.equal(formOf(asked, "g1/body:displayName").file, undefined);
  assert.deepEqual(rowsOf(asked.written_lists).find((list) => list.ref === "g1/body:definition.parts").files, ["payload"]);
  const doubled = await operationHandlers.operation_plan(runtime, { goal: { operations: ["fabric/344", "fabric/344"] }, answers: {} }, signal);
  assert.deepEqual(rowsOf(doubled.written_lists).filter((list) => list.ref.endsWith("/body:definition.parts")).map((list) => [list.ref, list.files]), [["g1/body:definition.parts", ["payload"]], ["g2/body:definition.parts", ["payload"]]]);
  assert.equal(asked.written_lists.says, undefined);
  assert.equal(formOf(asked, "g1/path_parameters:workspaceId").file, undefined);
  const { "g1/body:definition.parts[].path": _path, "g1/body:definition.parts[].payloadType": _type, "g1/body:definition.parts[].payload": _payload, ...rest } = request.answers;
  const blankFile = { ...rest, "g1/body:definition.parts": { each: [{ path: "notebook-content.ipynb", payloadType: "InlineBase64", payload: { file: " " } }] } };
  await assert.rejects(operationHandlers.operation_plan(runtime, { goal: request.goal, answers: blankFile }, signal), (error) => error.code === "answers_refused" && /the answer's text is empty/u.test(error.message));
});

test("several values given to an input that takes one are refused with that reason", async (t) => {
  const { runtime } = await planned(t);
  const request = { goal: { operations: ["fabric/344"] }, answers: { "g1/body:displayName": { value: ["Big", "Bigger"] } } };
  await assert.rejects(operationHandlers.operation_plan(runtime, request, signal), (error) => error.code === "answers_refused" && /is not of the type the input takes \(string\)/u.test(error.message));
  const typed = { goal: request.goal, answers: { "g1/body:definition.parts[].payloadType": { value: { any_of: ["InlineBase64"] } } } };
  await assert.rejects(operationHandlers.operation_plan(runtime, typed, signal), (error) => error.code === "answers_refused" && /takes one value, not a list or an object/u.test(error.message));
});
