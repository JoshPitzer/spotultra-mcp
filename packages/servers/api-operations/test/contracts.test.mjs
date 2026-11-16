import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createApiOperationsRuntime } from "../dist/src/index.js";
import { requestDescriptorAt, requiredWrapperResolves } from "../dist/src/contracts/controls/paths.js";
import { heldBody } from "../dist/src/execution/transport.js";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

const shape = JSON.parse(await readFile(new URL("../config/sources/shape.json", import.meta.url), "utf8"));
const checks = JSON.parse(await readFile(new URL("../config/contracts/codes.json", import.meta.url), "utf8")).checks;
const { unreadable } = JSON.parse(await readFile(new URL("../config/execution/downloads.json", import.meta.url), "utf8"));
const matchRefused = JSON.parse(await readFile(new URL("../config/responses/diagnostics.json", import.meta.url), "utf8")).match_refused;
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, content: lines, same_record: lines, person: lines, basis: "basis",
};
const member = { name: "id", type: "string", always_present: true };
const contract = {
  document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Things_Get", method: "GET", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [member, member] }] },
};

async function write(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
}

async function corpus(t, document = contract) {
  const root = await mkdtemp(join(tmpdir(), "contract-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "index.json", { ids: { fabric: { 70: { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" } } } });
  await write(root, "fabric/70/operation-contract/operation-contract.json", document);
  await write(root, "fabric/70/what-it-does.md", "---\ncapability: things/thing/get\npath: /v1/things\n---\n\n## What it does\n\nGets a thing.\n");
  await write(root, "fabric/70/search-terms.md", "## Search terms\n\n1. get thing\n");
  await write(root, "routing-index.json", { entries: [] });
  await write(root, "value-source-rules.json", rules);
  await write(root, "enum/1/enum.json", { id: 1, type: "string", closed: true, values: ["Capacity", "Tenant"] });
  return root;
}

async function runtimeFor(t, root) {
  const runtime = await createApiOperationsRuntime({ corpus_root: root, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => { throw new Error("no network in this test"); } });
  t.after(() => runtime.close());
  return runtime;
}

test("a refused contract names its file, the failing path and the reason", async (t) => {
  const runtime = await runtimeFor(t, await corpus(t));
  const refused = await runtime.executor.form({ plane: "fabric", id: "70" });
  assert.equal(refused.outcome, "refused");
  const reply = JSON.parse(refused.text);
  assert.equal(reply.code, "operation_contract_invalid");
  assert.equal(reply.contract, "fabric/70/operation-contract/operation-contract.json");
  assert.equal(reply.path, "id");
  assert.equal(reply.reason, checks.member_name_repeated);
});

test("a path reaches into the items of an array whatever the array member's name, and two readings of one path are ambiguous", () => {
  const item = { type: "object", members: [{ name: "dataType", type: "string" }, { name: "value", type: "string" }] };
  const members = [
    { name: "connectionDetails.parameters", type: "array", items: item },
    { name: "principals", type: "array", items: { type: "object", members: [{ name: "type", type: "string" }] } },
    { name: "credentials.kind", type: "string" },
    { name: "a", type: "object", members: [{ name: "b", type: "string" }] },
    { name: "a.b", type: "string" },
  ];
  assert.equal(requestDescriptorAt(members, "connectionDetails.parameters[].dataType"), item.members[0]);
  assert.equal(requestDescriptorAt(members, "connectionDetails.parameters[]"), item);
  assert.equal(requestDescriptorAt(members, "principals[].type").name, "type");
  assert.equal(requestDescriptorAt(members, "credentials.kind").name, "credentials.kind");
  assert.equal(requestDescriptorAt(members, "connectionDetails.parameters.dataType"), null);
  assert.equal(requestDescriptorAt(members, "a.b"), null);
});

function typedByBranch(branches) {
  return {
    document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Things_Create", method: "POST", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
    body: {
      required: true, root: { type: "object" }, additional_properties_allowed: false,
      members: [{ name: "settings.parameters", type: "array", required: true, items: { type: "object", members: [{ name: "dataType", type: "string", required: true }, { name: "value", type: "discriminated_scalar", required: false }] } }],
      discriminators: [{ path: "settings.parameters[].dataType", ownership: "person_owned", branches }],
    },
    response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
  };
}

const path = "settings.parameters[].value";
const typed = [
  { value: "Text", members: [path], required: [], member_types: [{ path, type: "string" }] },
  { value: "Boolean", members: [path], required: [], member_types: [{ path, type: "boolean" }] },
  { value: "Date", members: [path], required: [], member_types: [{ path, type: "string", format: "date" }] },
];

test("a request member typed per branch takes each branch's type at compose", async (t) => {
  const runtime = await runtimeFor(t, await corpus(t, typedByBranch(typed)));
  const compose = async (parameters) => JSON.parse((await runtime.executor.compose({ plane: "fabric", id: "70", values: { "body:settings.parameters": parameters } }, context)).text);
  assert.deepEqual((await compose([{ dataType: "Text", value: "https://example.com" }])).request.body.settings.parameters, [{ dataType: "Text", value: "https://example.com" }]);
  assert.deepEqual((await compose([{ dataType: "Boolean", value: true }])).request.body.settings.parameters, [{ dataType: "Boolean", value: true }]);
  assert.deepEqual((await compose([{ dataType: "Date", value: "2026-01-31" }])).request.body.settings.parameters, [{ dataType: "Date", value: "2026-01-31" }]);
  const undated = await compose([{ dataType: "Date", value: "tomorrow" }]);
  assert.equal(undated.code, "compose_refused");
  assert.ok(undated.violations.every((violation) => violation.path === path && violation.code === "constraint_violated" && violation.bound === "format"));
  const refused = await compose([{ dataType: "Boolean", value: "yes" }]);
  assert.equal(refused.code, "compose_refused");
  assert.ok(refused.violations.every((violation) => violation.path === path && violation.code === "wrong_type"));
});

test("a per-branch request member is refused when a branch that lists it gives no type, or only one type is given", async (t) => {
  const blankFormat = [typed[0], { ...typed[1], member_types: [{ path, type: "boolean", format: "" }] }];
  const untyped = [{ ...typed[0], member_types: undefined }, typed[1]].map((branch) => Object.fromEntries(Object.entries(branch).filter(([, value]) => value !== undefined)));
  const single = typed.map((branch) => ({ ...branch, member_types: [{ path, type: "string" }] }));
  for (const branches of [untyped, single, blankFormat]) {
    const runtime = await runtimeFor(t, await corpus(t, typedByBranch(branches)));
    assert.equal(JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text).code, "operation_contract_invalid");
  }
});

test("a discriminator with one branch loads, and an enum value with no listed branch is a branch with no members", async (t) => {
  const scoped = {
    document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Policies_Set", method: "POST", path: "/v1/policies", host: "api.fabric.microsoft.com", execution_identity: "either",
    body: {
      required: true, root: { type: "object" }, additional_properties_allowed: false,
      members: [{ name: "scopeType", type: "string", required: true, enum_ref: 1 }, { name: "capacityId", type: "string", required: false }],
      discriminators: [{ path: "scopeType", ownership: "person_owned", branches: [{ value: "Capacity", members: ["capacityId"], required: ["capacityId"] }] }],
    },
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
  };
  const runtime = await runtimeFor(t, await corpus(t, scoped));
  const compose = async (values) => JSON.parse((await runtime.executor.compose({ plane: "fabric", id: "70", values }, context)).text);
  assert.deepEqual((await compose({ "body:scopeType": "Tenant" })).request.body, { scopeType: "Tenant" });
  assert.deepEqual((await compose({ "body:scopeType": "Capacity", "body:capacityId": "c-1" })).request.body, { scopeType: "Capacity", capacityId: "c-1" });
  assert.deepEqual((await compose({ "body:scopeType": "Tenant", "body:capacityId": "c-1" })).violations.map((violation) => violation.code), ["unknown_member"]);
  assert.deepEqual((await compose({ "body:scopeType": "Capacity" })).violations.map((violation) => violation.code), ["missing_required"]);
  assert.ok((await compose({ "body:scopeType": "Elsewhere" })).violations.every((violation) => violation.code === "value_not_permitted"));
});

test("a required wrapper resolves through flattened member names at any depth", () => {
  const flat = [{ name: "creationPayload.scope.type", type: "string" }, { name: "creationPayload.scope.id", type: "string" }];
  assert.equal(requiredWrapperResolves(flat, "creationPayload.scope"), true);
  assert.equal(requiredWrapperResolves(flat, "creationPayload"), true);
  assert.equal(requiredWrapperResolves(flat, "creationPayload.other"), false);
  assert.equal(requiredWrapperResolves(flat, "creationPayload.scope.type"), false);
  const nested = [{ name: "a", type: "object", members: [{ name: "b.c", type: "string" }] }];
  assert.equal(requiredWrapperResolves(nested, "a.b"), true);
  assert.equal(requiredWrapperResolves(nested, "a.d"), false);
});

function wrapped(when) {
  return {
    document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Reports_Create", method: "POST", path: "/v1/reports", host: "api.fabric.microsoft.com", execution_identity: "either",
    body: {
      required: true, root: { type: "object" }, additional_properties_allowed: false,
      members: [{ name: "displayName", type: "string", required: true }, { name: "payload.reference.kind", type: "string", required: false }, { name: "payload.reference.itemId", type: "string", required: false }],
      discriminators: [{ path: "payload.reference.kind", ownership: "person_owned", branches: [{ value: "ById", members: ["payload.reference.itemId"], required: ["payload.reference.itemId"] }, { value: "ByVariable", members: [], required: [] }] }],
      required_wrappers: [{ path: "payload.reference", when }],
    },
    response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
  };
}

test("a discriminator is required only when its parent object is present or required", async (t) => {
  const optional = await runtimeFor(t, await corpus(t, wrapped("parent_present")));
  const compose = async (runtime, values) => JSON.parse((await runtime.executor.compose({ plane: "fabric", id: "70", values }, context)).text);
  assert.deepEqual((await compose(optional, { "body:displayName": "Sales" })).request.body, { displayName: "Sales" });
  assert.deepEqual((await compose(optional, { "body:displayName": "Sales", "body:payload.reference.itemId": "i-1" })).violations.map((violation) => violation.path), ["payload.reference.kind"]);
  assert.deepEqual((await compose(optional, { "body:displayName": "Sales", "body:payload.reference.kind": "ById", "body:payload.reference.itemId": "i-1" })).request.body, { displayName: "Sales", payload: { reference: { kind: "ById", itemId: "i-1" } } });
  const always = await runtimeFor(t, await corpus(t, wrapped("always")));
  assert.ok((await compose(always, { "body:displayName": "Sales" })).violations.some((violation) => violation.path === "payload.reference.kind" && violation.code === "missing_required"));
});

const paged = {
  document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Things_List", method: "GET", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, pagination: { collection_path: "value", continuation_uri_path: "continuationUri", continuation_token_path: "continuationToken", token_query_parameter: "continuationToken" }, members: [
    { name: "value", type: "array", always_present: true, items: { type: "object", members: [{ name: "id", type: "string", always_present: true }] } },
    { name: "continuationToken", type: "string", always_present: false },
    { name: "continuationUri", type: "string", always_present: false },
  ] }] },
};

test("an empty page is refused with the reason and the saved file", async (t) => {
  const root = await corpus(t, paged);
  const downloads = await mkdtemp(join(tmpdir(), "contract-downloads-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const runtime = await createApiOperationsRuntime({ corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => new Response("", { status: 200, headers: { "content-type": "application/json" } }) });
  t.after(() => runtime.close());
  const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
  const reply = JSON.parse((await runtime.executor.send({ plane: "fabric", id: "70", operation_sha256: form.operation_sha256, values: {} }, context)).text);
  assert.equal(reply.code, "api_response_invalid");
  assert.equal(reply.http_status, 200);
  assert.equal(reply.reason, unreadable.empty);
  assert.equal(reply.download.bytes, 0);
  assert.equal(reply.body_unreadable, true);
  assert.match(reply.media_type, /json/u);
  assert.ok(Object.hasOwn(reply, "content_length"));
});

async function bodyReply(t, document, response, evidence) {
  const root = await corpus(t, document);
  if (evidence !== undefined) await write(root, "fabric/70/evidence.md", evidence);
  const downloads = await mkdtemp(join(tmpdir(), "contract-downloads-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const runtime = await createApiOperationsRuntime({ corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => response() });
  t.after(() => runtime.close());
  const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
  return JSON.parse((await runtime.executor.send({ plane: "fabric", id: "70", operation_sha256: form.operation_sha256, values: {} }, context)).text);
}

test("a body declared but not received is refused as lost, and an unpaged unreadable body is refused, not returned as a bare download", async (t) => {
  const lost = await bodyReply(t, paged, () => new Response("", { status: 200, headers: { "content-type": "application/json", "content-length": "682" } }));
  assert.equal(lost.reason, unreadable.lost);
  assert.equal(lost.content_length, "682");
  const unpaged = { ...paged, response: { variants: [{ ...paged.response.variants[0], pagination: undefined }] } };
  delete unpaged.response.variants[0].pagination;
  const bare = await bodyReply(t, unpaged, () => new Response("", { status: 200, headers: { "content-type": "application/json" } }));
  assert.equal(bare.code, "api_response_invalid");
  assert.equal(bare.reason, unreadable.empty);
  const whole = await bodyReply(t, unpaged, () => new Response(JSON.stringify({ value: [{ id: "a" }] }), { status: 200, headers: { "content-type": "application/json" } }));
  assert.deepEqual(whole.response.data.value, [{ id: "a" }]);
});

test("a downloaded body keeps its Response reachable until the body is read", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc");
  let reference;
  const body = (() => {
    const response = new Response(JSON.stringify({ value: [1, 2, 3] }));
    reference = new WeakRef(response);
    return heldBody(response);
  })();
  for (let round = 0; round < 3; round += 1) { collect(); await new Promise((resolve) => setImmediate(resolve)); }
  assert.notEqual(reference.deref(), undefined);
  assert.deepEqual(JSON.parse(await new Response(body).text()), { value: [1, 2, 3] });
});

test("a malformed or unmatchable match is refused with the reason", async (t) => {
  const root = await corpus(t, paged);
  const downloads = await mkdtemp(join(tmpdir(), "contract-downloads-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const runtime = await createApiOperationsRuntime({ corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => new Response(JSON.stringify({ value: [{ id: "a" }, { id: "b" }] }), { status: 200, headers: { "content-type": "application/json" } }) });
  t.after(() => runtime.close());
  const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
  const send = async (match) => JSON.parse((await runtime.executor.send({ plane: "fabric", id: "70", operation_sha256: form.operation_sha256, values: {}, match }, context)).text);
  const shape = await send({ "response:value[].id": "a" });
  assert.equal(shape.code, "invalid_projection_request");
  assert.equal(shape.reason, matchRefused.shape);
  assert.equal((await send({ path: "response:value[].name", equals: "a" })).reason, matchRefused.path);
  assert.equal((await send({ path: "response:value[].id", equals: "b" })).response.match_outcome, "unique");
});

const parameters = {
  document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Parameters_List", method: "GET", path: "/v1/parameters", host: "api.fabric.microsoft.com", execution_identity: "either",
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [
    { name: "value", type: "array", always_present: true, items: { type: "object", members: [
      { name: "name", type: "string", always_present: true },
      { name: "allowedValues", type: "array", always_present: false, items: { type: "string" } },
      { name: "details.kind", type: "string", always_present: false },
    ] } },
  ] }] },
};

async function parametersReply(t, value) {
  const root = await corpus(t, parameters);
  const downloads = await mkdtemp(join(tmpdir(), "contract-downloads-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const runtime = await createApiOperationsRuntime({ corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => new Response(JSON.stringify({ value }), { status: 200, headers: { "content-type": "application/json" } }) });
  t.after(() => runtime.close());
  const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
  return JSON.parse((await runtime.executor.send({ plane: "fabric", id: "70", operation_sha256: form.operation_sha256, values: {} }, context)).text);
}

test("a coercion is accepted only on a member of the type it converts to, and a member is read in either form", async (t) => {
  const withMembers = (...members) => ({ ...parameters, response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: true, items: { type: "object", members } }] }] } });
  const reply = async (members, value) => {
    const root = await corpus(t, withMembers(...members));
    const downloads = await mkdtemp(join(tmpdir(), "contract-downloads-"));
    t.after(() => rm(downloads, { recursive: true, force: true }));
    const runtime = await createApiOperationsRuntime({ corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => new Response(JSON.stringify({ value }), { status: 200, headers: { "content-type": "application/json" } }) });
    t.after(() => runtime.close());
    const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
    if (form.code === "operation_contract_invalid") return form;
    return JSON.parse((await runtime.executor.send({ plane: "fabric", id: "70", operation_sha256: form.operation_sha256, values: {} }, context)).text);
  };
  const size = { name: "size", type: "integer", always_present: false, coercion: "canonical_base10_integer_string" };
  const folder = { name: "folder", type: "boolean", always_present: false, coercion: "canonical_boolean_string" };
  const read = await reply([size, folder], [{ size: "12", folder: "true" }, { size: 12, folder: false }, { size: "-3", folder: "false" }]);
  assert.equal(read.code, undefined, JSON.stringify(read));
  assert.deepEqual(read.response.data.value, [{ size: 12, folder: true }, { size: 12, folder: false }, { size: -3, folder: false }]);
  for (const [value, path] of [[{ folder: "1" }, "folder"], [{ folder: "True" }, "folder"], [{ size: "1e3" }, "size"], [{ size: " 4" }, "size"]]) {
    const refused = await reply([size, folder], [value]);
    assert.equal(refused.code, "response_contract_violation", JSON.stringify(value));
    assert.equal(refused.diagnostic.path, `response:value[0].${path}`);
  }
  for (const member of [{ ...size, coercion: "canonical_boolean_string" }, { ...folder, coercion: "canonical_base10_integer_string" }, { name: "label", type: "string", always_present: false, coercion: "canonical_boolean_string" }, { ...folder, coercion: "toString" }]) {
    assert.equal((await reply([member], [])).code, "operation_contract_invalid", JSON.stringify(member));
  }
});

test("a null optional member and a null array item are accepted and kept; a null always-present member is refused", async (t) => {
  const value = [{ name: "a", allowedValues: null }, { name: "b", allowedValues: [null, "2.0"], details: { kind: null } }, { name: "c" }];
  const accepted = await parametersReply(t, value);
  assert.deepEqual(accepted.response.data.value, value);
  const refused = await parametersReply(t, [{ name: null }]);
  assert.equal(refused.code, "response_contract_violation");
  assert.equal(refused.diagnostic.path, "response:value[0].name");
});

test("a read that reached the end of the list is complete even when the collected items were trimmed", async (t) => {
  const many = Array.from({ length: 150 }, (_, index) => ({ id: String(index) }));
  const finished = await bodyReply(t, paged, () => new Response(JSON.stringify({ value: many }), { status: 200, headers: { "content-type": "application/json" } }));
  assert.equal(finished.outcome, "completed");
  assert.equal(finished.operation_complete, true);
  assert.equal(finished.result_complete, false);
  assert.equal(finished.stop_reason, "max_items");
  assert.equal(finished.truncated, true);
  const more = await bodyReply(t, paged, () => new Response(JSON.stringify({ value: many, continuationToken: "next" }), { status: 200, headers: { "content-type": "application/json" } }));
  assert.equal(more.outcome, "in_progress");
  assert.equal(more.operation_complete, false);
});

test("a refused call names the delegated scopes Microsoft documents for the operation", async (t) => {
  const evidence = "# Evidence\n\nRequired Scope: `Report.ReadWrite.All` or `Report.Read.All`. (`paths[\"/v1/things\"][\"get\"].description`)\n";
  const refused = await bodyReply(t, paged, () => new Response(null, { status: 401 }), evidence);
  assert.deepEqual(refused.required_scopes, ["Report.ReadWrite.All", "Report.Read.All"]);
  assert.equal(typeof refused.scope_hint, "string");
  const read = await bodyReply(t, paged, () => new Response(JSON.stringify({ value: [] }), { status: 200, headers: { "content-type": "application/json" } }), evidence);
  assert.equal(read.required_scopes, undefined);
  const unstated = await bodyReply(t, paged, () => new Response(null, { status: 403 }));
  assert.equal(unstated.required_scopes, undefined);
});
