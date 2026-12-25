import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { offlineRuntime } from "./support/offline-runtime.mjs";
import { writeFixtureOperation, writeCorpusFile as write, writeExecutionIdentity } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { enclosingAddress } from "../dist/src/planning/input-facts.js";
import { createPlanningCorpus } from "../dist/src/composition/planning.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { contractsConfig, enumChoicesView, executionConfig, heldBody, requestDescriptorAt, requestsConfig, requiredWrapperResolves, responsesConfig, sourcesConfig } from "@spotultra/server-core";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { slotsOf } from "./support/form-replies.mjs";

const shape = sourcesConfig.shape;
const checks = contractsConfig.codes.checks;
const { unreadable } = executionConfig.downloads;
const matchRefused = responsesConfig.diagnostics.match_refused;
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, content: lines, same_record: lines, person: lines, basis: "basis",
};
const member = { name: "id", type: "string", always_present: true };
const contract = {
  document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Things_Get", method: "GET", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [member, member] }] },
};

const captured = new WeakMap();

async function sendingRuntime(t, root, options = {}) {
  const sent = [];
  const runtime = await createApiOperationsRuntime({ corpus_root: root, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async (url, init) => {
    const body = init.body === undefined || init.body === null ? "" : await new Response(init.body).text();
    sent.push({ url: String(url), method: init.method, body: body === "" ? undefined : JSON.parse(body) });
    return new Response(JSON.stringify({ error: { code: "Captured" } }), { status: 400, headers: { "content-type": "application/json" } });
  }, ...options });
  t.after(() => runtime.close());
  captured.set(runtime, sent);
  return runtime;
}

async function built(runtime, values) {
  const sent = captured.get(runtime);
  const before = sent.length;
  const reply = JSON.parse((await runtime.executor.send({ plane: "fabric", id: "70", values }, context)).text);
  if (sent.length === before) return reply;
  assert.equal(sent.length, before + 1);
  return { ...reply, request: sent[before] };
}

async function corpus(t, document = contract) {
  const root = await mkdtemp(join(tmpdir(), "contract-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "index.json", { ids: { fabric: { 70: { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" } } } });
  await writeFixtureOperation(root, "fabric/70", document);
  await write(root, "fabric/70/what-it-does.md", "---\ncapability: things/thing/get\npath: /v1/things\n---\n\n## What it does\n\nGets a thing.\n");
  await write(root, "fabric/70/search-terms.md", "## Search terms\n\n1. get thing\n");
  await copyServiceDiagnostics(root);
  await write(root, sourcesConfig.layout.rules_file, rules);
  await write(root, "enum/1/enum.json", { id: 1, type: "string", closed: true, values: ["Capacity", "Tenant"] });
  return root;
}

test("a refused contract names its file, the failing path and the reason", async (t) => {
  const runtime = await offlineRuntime(t, context, await corpus(t));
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

test("a request member typed per branch takes each branch's type when the request is built", async (t) => {
  const runtime = await sendingRuntime(t, await corpus(t, typedByBranch(typed)));
  const compose = async (parameters) => built(runtime, { "body:settings.parameters": parameters });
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
    const runtime = await offlineRuntime(t, context, await corpus(t, typedByBranch(branches)));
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
  const runtime = await sendingRuntime(t, await corpus(t, scoped));
  const compose = async (values) => built(runtime, values);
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
  assert.equal(requiredWrapperResolves(flat, "creationPayload.scope.type"), true);
  assert.equal(requiredWrapperResolves(flat, "creationPayload.scope.type.kind"), false);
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
  const optional = await sendingRuntime(t, await corpus(t, wrapped("parent_present")));
  const compose = async (runtime, values) => built(runtime, values);
  assert.deepEqual((await compose(optional, { "body:displayName": "Sales" })).request.body, { displayName: "Sales" });
  assert.deepEqual((await compose(optional, { "body:displayName": "Sales", "body:payload.reference.itemId": "i-1" })).violations.map((violation) => violation.path), ["payload.reference.kind"]);
  assert.deepEqual((await compose(optional, { "body:displayName": "Sales", "body:payload.reference.kind": "ById", "body:payload.reference.itemId": "i-1" })).request.body, { displayName: "Sales", payload: { reference: { kind: "ById", itemId: "i-1" } } });
  const always = await sendingRuntime(t, await corpus(t, wrapped("always")));
  assert.ok((await compose(always, { "body:displayName": "Sales" })).violations.some((violation) => violation.path === "payload.reference.kind" && violation.code === "missing_required"));
});

test("a required wrapper on a scalar requires it in each object that is present, and not where the object is absent", async (t) => {
  const contract = wrapped("parent_present");
  contract.body.members.push({ name: "scale.enabled", type: "boolean", required: false }, { name: "scale.minimum", type: "integer", required: false }, { name: "links", type: "array", required: false, items: { type: "object", members: [{ name: "name", type: "string", required: true }, { name: "target.itemId", type: "string", required: false }, { name: "target.path", type: "string", required: false }] } });
  contract.body.required_wrappers.push({ path: "scale.enabled", when: "parent_present" }, { path: "scale.minimum", when: "parent_present" }, { path: "links[].target.itemId", when: "parent_present" });
  const runtime = await sendingRuntime(t, await corpus(t, contract));
  const compose = async (values) => built(runtime, values);
  const refused = async (values) => (await compose(values)).violations?.map((violation) => `${violation.path} ${violation.code}`);
  assert.deepEqual((await compose({ "body:displayName": "Sales" })).request.body, { displayName: "Sales" });
  assert.deepEqual((await compose({ "body:displayName": "Sales", "body:scale.enabled": true, "body:scale.minimum": 1 })).request.body, { displayName: "Sales", scale: { enabled: true, minimum: 1 } });
  assert.deepEqual(await refused({ "body:displayName": "Sales", "body:scale.enabled": true }), ["scale.minimum missing_required"]);
  const link = { name: "a", target: { itemId: "i-1", path: "p" } };
  assert.deepEqual((await compose({ "body:displayName": "Sales", "body:links": [link, { name: "b" }] })).request.body.links, [link, { name: "b" }]);
  assert.deepEqual(await refused({ "body:displayName": "Sales", "body:links": [link, { name: "b", target: { path: "p" } }] }), ["links[].target.itemId missing_required"]);
});

test("a required wrapper that resolves to no member, or to more than one, is still refused at load", async (t) => {
  const refused = async (document) => JSON.parse((await (await offlineRuntime(t, context, await corpus(t, document))).executor.form({ plane: "fabric", id: "70" })).text);
  const missing = wrapped("parent_present");
  missing.body.required_wrappers = [{ path: "payload.reference.name", when: "parent_present" }];
  const reply = await refused(missing);
  assert.equal(reply.code, "operation_contract_invalid");
  assert.equal(reply.reason, checks.required_wrapper_unresolved);
  assert.equal(reply.path, "payload.reference.name");
  const twice = [{ name: "a.b", type: "string" }, { name: "a", type: "object", members: [{ name: "b", type: "string" }] }];
  assert.equal(requiredWrapperResolves(twice, "a.b"), false);
  assert.equal(requiredWrapperResolves(twice, "a.c"), false);
});

function grouped(groups) {
  const contract = wrapped("parent_present");
  contract.body.members.push({ name: "definition.format", type: "string", required: false }, { name: "definition.parts", type: "array", required: false, items: { type: "object", members: [{ name: "path", type: "string", required: true }] } });
  contract.body.required_wrappers.push({ path: "definition.parts", when: "parent_present" });
  contract.body.member_groups = groups;
  return contract;
}

test("a member group lets a request send exactly one of its members, checks the one sent, and the form states the rule", async (t) => {
  const root = await corpus(t, grouped([{ members: ["definition", "payload"], choose: "exactly_one" }]));
  await write(root, "fabric/70/operation-contract/operation-contract-value-directory.json", { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: "70", members: [] });
  const runtime = await sendingRuntime(t, root);
  const compose = async (values) => built(runtime, values);
  const refused = async (values) => (await compose(values)).violations?.map((violation) => `${violation.path} ${violation.code} ${(violation.members ?? []).join(",")}`);
  const definition = { "body:definition.parts": [{ path: "a" }] };
  const reference = { "body:payload.reference.kind": "ById", "body:payload.reference.itemId": "i-1" };
  assert.deepEqual((await compose({ "body:displayName": "Sales", ...definition })).request.body, { displayName: "Sales", definition: { parts: [{ path: "a" }] } });
  assert.deepEqual((await compose({ "body:displayName": "Sales", ...reference })).request.body, { displayName: "Sales", payload: { reference: { kind: "ById", itemId: "i-1" } } });
  assert.deepEqual(await refused({ "body:displayName": "Sales", ...definition, ...reference }), ["definition members_exclusive definition,payload", "payload members_exclusive definition,payload"]);
  assert.deepEqual(await refused({ "body:displayName": "Sales" }), ["definition member_group_missing definition,payload", "payload member_group_missing definition,payload"]);
  assert.deepEqual(await refused({ "body:displayName": "Sales", "body:definition.format": "PBIR" }), ["definition.parts missing_required "]);
  const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
  assert.deepEqual(form.member_groups, [{ members: ["definition", "payload"], choose: "exactly_one", says: executionConfig.form.member_groups.says.exactly_one }]);
});

test("a member group of at most one lets a request send none of its members, or one, and the form states the rule", async (t) => {
  const root = await corpus(t, grouped([{ members: ["definition", "payload"], choose: "at_most_one" }]));
  await write(root, "fabric/70/operation-contract/operation-contract-value-directory.json", { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: "70", members: [] });
  const runtime = await sendingRuntime(t, root);
  const definition = { "body:definition.parts": [{ path: "a" }] };
  const reference = { "body:payload.reference.kind": "ById", "body:payload.reference.itemId": "i-1" };
  assert.deepEqual((await built(runtime, { "body:displayName": "Sales" })).request.body, { displayName: "Sales" });
  assert.deepEqual((await built(runtime, { "body:displayName": "Sales", ...definition })).request.body, { displayName: "Sales", definition: { parts: [{ path: "a" }] } });
  const both = await built(runtime, { "body:displayName": "Sales", ...definition, ...reference });
  assert.deepEqual(both.violations.map((violation) => `${violation.path} ${violation.code}`), ["definition members_exclusive", "payload members_exclusive"]);
  const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
  assert.deepEqual(form.member_groups, [{ members: ["definition", "payload"], choose: "at_most_one", says: executionConfig.form.member_groups.says.at_most_one }]);
});

test("a member group is decided on a body whose members were spooled, by their presence, without reading them back", async (t) => {
  const root = await corpus(t, grouped([{ members: ["definition", "payload"], choose: "exactly_one" }]));
  await write(root, "fabric/70/operation-contract/operation-contract-value-directory.json", { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: "70", members: [] });
  const spool = await mkdtemp(join(tmpdir(), "contract-spool-"));
  t.after(() => rm(spool, { recursive: true, force: true }));
  const registered = new Map();
  const runtime = await sendingRuntime(t, root, { spool_root: spool, spool_registry: { sha256: (value) => registered.get(value), owns: (location) => registered.has(location), claim: async (value) => registered.has(value) ? value : undefined, release: (location) => rm(location, { force: true }), check_max_bytes: 1048576 } });
  const spooled = async (text) => {
    const path = join(spool, String(registered.size));
    await writeFile(path, text);
    registered.set(path, createHash("sha256").update(text).digest("hex"));
    return path;
  };
  const reads = [];
  const readSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (path, ...rest) => { if (String(path).startsWith(spool)) reads.push(path); return readSync(path, ...rest); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const compose = async (values) => built(runtime, values);
  const format = "f".repeat(70000);
  const taken = await compose({ "body:displayName": "Sales", "body:definition.format": await spooled(format), "body:definition.parts": [{ path: "a" }] });
  assert.equal(taken.requests_attempted, 1, JSON.stringify(taken.violations));
  assert.equal(taken.request.body.definition.format, format);
  reads.length = 0;
  const both = await compose({ "body:displayName": "Sales", "body:definition.format": await spooled(format), "body:definition.parts": [{ path: "a" }], "body:payload.reference.kind": "ById", "body:payload.reference.itemId": await spooled("i".repeat(70000)) });
  assert.deepEqual(both.violations.map((violation) => `${violation.path} ${violation.code}`), ["definition members_exclusive", "payload members_exclusive"]);
  assert.deepEqual(reads, [], "no spooled member is read back to decide the group");
});

test("a member group must name sibling body members, at least two, with a known choice", async (t) => {
  const refused = async (groups) => JSON.parse((await (await offlineRuntime(t, context, await corpus(t, grouped(groups)))).executor.form({ plane: "fabric", id: "70" })).text);
  for (const [groups, path] of [[[{ members: ["definition", "other"], choose: "exactly_one" }], "other"], [[{ members: ["definition", "payload.reference"], choose: "exactly_one" }], "payload.reference"], [[{ members: ["definition.parts[]", "definition.format"], choose: "exactly_one" }], "definition.parts[]"]]) {
    const reply = await refused(groups);
    assert.equal(reply.code, "operation_contract_invalid");
    assert.equal(reply.reason, checks.member_group_unresolved);
    assert.equal(reply.path, path);
  }
  for (const [groups, reason, path] of [
    [[{ members: ["definition"], choose: "exactly_one" }], checks.member_group_members_too_few, "members"],
    [[{ members: ["definition", "payload"], choose: "any" }], checks.member_group_choose_unknown, "definition"],
    [[{ members: ["definition", "payload"] }], checks.member_group_choose_unknown, "definition"],
    [[{ members: ["definition", "definition"], choose: "exactly_one" }], checks.member_group_member_repeated, "definition"],
    [[{ members: ["definition", "payload"], choose: "exactly_one", when: "always" }], checks.member_group_key_unknown, "when"],
    [[], checks.member_groups_malformed, "member_groups"],
  ]) {
    const reply = await refused(groups);
    assert.deepEqual([reply.code, reply.reason, reply.path], ["operation_contract_invalid", reason, path]);
  }
});

test("a member group may not hold a member the contract requires whenever its parent is present", async (t) => {
  const refused = async (document) => JSON.parse((await (await offlineRuntime(t, context, await corpus(t, document))).executor.form({ plane: "fabric", id: "70" })).text);
  const required = await refused(grouped([{ members: ["displayName", "definition"], choose: "exactly_one" }]));
  assert.deepEqual([required.code, required.reason, required.path], ["operation_contract_invalid", checks.member_group_member_required, "displayName"]);
  const wrapped = grouped([{ members: ["definition", "payload"], choose: "exactly_one" }]);
  wrapped.body.required_wrappers.push({ path: "payload", when: "always" });
  const wrapper = await refused(wrapped);
  assert.deepEqual([wrapper.code, wrapper.reason, wrapper.path], ["operation_contract_invalid", checks.member_group_member_required, "payload"]);
});

test("a request with no body at all sends none of a top-level member group, and is refused when the body is optional", async (t) => {
  const document = grouped([{ members: ["definition", "payload"], choose: "exactly_one" }]);
  document.body.required = false;
  const runtime = await sendingRuntime(t, await corpus(t, document));
  const compose = async (values) => built(runtime, values);
  assert.deepEqual((await compose({})).violations.map((violation) => `${violation.path} ${violation.code} ${violation.members.join(",")}`), ["definition member_group_missing definition,payload", "payload member_group_missing definition,payload"]);
  assert.deepEqual((await compose({ "body:displayName": "Sales", "body:definition.parts": [{ path: "a" }] })).request.body, { displayName: "Sales", definition: { parts: [{ path: "a" }] } });
});

function updated(root = { type: "object", min_properties: 1 }, extra = []) {
  return {
    document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Items_UpdateThing", method: "PATCH", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
    body: { required: true, root, additional_properties_allowed: false, members: [{ name: "displayName", type: "string", required: false }, { name: "description", type: "string", required: false }, ...extra] },
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
  };
}

test("a body with a least number of members is refused before anything is sent when it has fewer, and the form states the rule", async (t) => {
  const root = await corpus(t, updated());
  await write(root, "fabric/70/operation-contract/operation-contract-value-directory.json", { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: "70", members: [] });
  const runtime = await sendingRuntime(t, root);
  const compose = async (values) => built(runtime, values);
  const empty = await compose({});
  assert.equal(empty.request, undefined, "nothing is sent");
  assert.deepEqual(empty.violations.map((violation) => `${violation.path} ${violation.code} ${violation.bound} ${violation.limit} ${violation.members.join(",")}`), ["$root constraint_violated min_properties 1 displayName,description"]);
  assert.deepEqual((await compose({ "body:description": "Sales" })).request.body, { description: "Sales" });
  const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
  assert.deepEqual(form.body_min_properties, { min_properties: 1, members: ["displayName", "description"], says: executionConfig.form.body_min_properties.says });
});

test("an array element with a least number of members is refused when it has fewer", async (t) => {
  const items = { name: "items", type: "array", required: false, items: { type: "object", min_properties: 1, members: [{ name: "objectId", type: "string", required: false }, { name: "logicalId", type: "string", required: false }] } };
  const runtime = await sendingRuntime(t, await corpus(t, updated({ type: "object" }, [items])));
  const compose = async (values) => built(runtime, values);
  const refused = await compose({ "body:items": [{ objectId: "o-1" }, {}] });
  assert.equal(refused.request, undefined, "nothing is sent");
  assert.deepEqual(refused.violations.map((violation) => `${violation.code} ${violation.bound} ${violation.limit} ${violation.members.join(",")}`), ["constraint_violated min_properties 1 objectId,logicalId"]);
  assert.deepEqual((await compose({ "body:items": [{ objectId: "o-1" }, { logicalId: "l-1" }] })).request.body, { items: [{ objectId: "o-1" }, { logicalId: "l-1" }] });
});

test("a least number of members must be a positive integer on an object", async (t) => {
  const refused = async (document) => JSON.parse((await (await offlineRuntime(t, context, await corpus(t, document))).executor.form({ plane: "fabric", id: "70" })).text);
  for (const document of [updated({ type: "object", min_properties: 0 }), updated({ type: "object", min_properties: "1" }), updated({ type: "object" }, [{ name: "comment", type: "string", required: false, min_properties: 1 }])]) {
    assert.equal((await refused(document)).code, "operation_contract_invalid");
  }
});

function writeContract(operation, body) {
  return {
    document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation, method: "POST", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
    body: { required: true, root: { type: "object" }, additional_properties_allowed: false, ...body },
    response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
  };
}

const text = (name, required = false) => ({ name, type: "string", required });
const credential = (name) => `credentialDetails.credentials.${name}`;
const cloud = ["ShareableCloud", "VirtualNetworkGateway"];

function scopedCredentials(scope = { path: "connectivityType", values: cloud }) {
  return writeContract("Connections_Create", {
    members: [
      text("connectivityType", true), text("gatewayId"), text(credential("credentialType")),
      { name: credential("values"), type: "array", required: false, items: { type: "object", members: [text("gatewayId", true), text("encryptedCredentials", true)] } },
      ...["username", "password", "key", "tenantId", "servicePrincipalClientId"].map((name) => text(credential(name))),
    ],
    discriminators: [
      { path: "connectivityType", ownership: "person_owned", branches: [
        { value: "OnPremisesGateway", members: ["gatewayId", credential("credentialType"), credential("values")], required: ["gatewayId", credential("credentialType"), credential("values")] },
        { value: "ShareableCloud", members: [credential("credentialType")], required: [credential("credentialType")] },
        { value: "VirtualNetworkGateway", members: ["gatewayId", credential("credentialType")], required: ["gatewayId", credential("credentialType")] },
      ] },
      { path: credential("credentialType"), ownership: "person_owned", scope, branches: [
        { value: "Basic", members: [credential("username"), credential("password")], required: [credential("username")] },
        { value: "Key", members: [credential("key")], required: [credential("key")] },
        { value: "ServicePrincipal", members: [credential("tenantId"), credential("servicePrincipalClientId")], required: [credential("tenantId"), credential("servicePrincipalClientId")] },
        { value: "Anonymous", members: [], required: [] },
      ] },
    ],
  });
}

function composer(runtime) {
  return async (values) => {
    const reply = await built(runtime, values);
    return reply.violations === undefined ? reply : [...new Set(reply.violations.map((violation) => `${violation.code} ${violation.path}`))].sort();
  };
}

test("a discriminator scoped to branches of another applies only under them, and under the others that branch's own members govern", async (t) => {
  const compose = composer(await sendingRuntime(t, await corpus(t, scopedCredentials())));
  const given = (connectivityType, credentialType, members = {}) => ({ "body:connectivityType": connectivityType, [`body:${credential("credentialType")}`]: credentialType, ...Object.fromEntries(Object.entries(members).map(([name, value]) => [name === "gatewayId" ? `body:${name}` : `body:${credential(name)}`, value])) });
  const values = [{ gatewayId: "g-1", encryptedCredentials: "e-1" }];
  assert.deepEqual((await compose(given("ShareableCloud", "Basic", { username: "u-1" }))).request.body, { connectivityType: "ShareableCloud", credentialDetails: { credentials: { credentialType: "Basic", username: "u-1" } } });
  assert.deepEqual(await compose(given("ShareableCloud", "Basic")), [`missing_required ${credential("username")}`]);
  assert.deepEqual(await compose(given("ShareableCloud", "Basic", { username: "u-1", key: "k-1" })), [`unknown_member ${credential("key")}`]);
  assert.deepEqual(await compose(given("VirtualNetworkGateway", "ServicePrincipal", { gatewayId: "g-1", tenantId: "t-1" })), [`missing_required ${credential("servicePrincipalClientId")}`]);
  assert.deepEqual((await compose(given("ShareableCloud", "Anonymous"))).request.body, { connectivityType: "ShareableCloud", credentialDetails: { credentials: { credentialType: "Anonymous" } } });
  assert.deepEqual(await compose(given("ShareableCloud", "Basic", { username: "u-1", values })), [`unknown_member ${credential("values")}`]);
  assert.deepEqual(await compose(given("ShareableCloud", "Windows")), [`value_not_permitted ${credential("credentialType")}`]);
  assert.deepEqual((await compose(given("OnPremisesGateway", "Basic", { gatewayId: "g-1", values }))).request.body, { connectivityType: "OnPremisesGateway", gatewayId: "g-1", credentialDetails: { credentials: { credentialType: "Basic", values } } });
  assert.deepEqual((await compose(given("OnPremisesGateway", "Windows", { gatewayId: "g-1", values }))).request.body.credentialDetails.credentials.credentialType, "Windows");
  assert.deepEqual(await compose(given("OnPremisesGateway", "Basic", { gatewayId: "g-1", values, username: "u-1", password: "p-1" })), [`unknown_member ${credential("password")}`, `unknown_member ${credential("username")}`]);
  assert.deepEqual(await compose(given("OnPremisesGateway", "Key", { gatewayId: "g-1" })), [`missing_required ${credential("values")}`]);
});

function schedule() {
  const occurrence = (name) => `configuration.occurrence.${name}`;
  return writeContract("Schedules_Create", {
    members: [
      { name: "enabled", type: "boolean", required: true },
      { name: "configuration", type: "object", required: true, members: [
        text("type", true), text("startDateTime", true),
        { name: "interval", type: "integer", required: false },
        { name: "times", type: "array", required: false, items: { type: "string" } },
        { name: "occurrence", type: "object", required: false, members: [text("occurrenceType", true), { name: "dayOfMonth", type: "integer", required: false }, text("weekIndex"), text("weekday")] },
      ] },
    ],
    discriminators: [
      { path: "configuration.type", ownership: "person_owned", branches: [
        { value: "Cron", members: ["configuration.interval"], required: ["configuration.interval"] },
        { value: "Daily", members: ["configuration.times"], required: ["configuration.times"] },
        { value: "Monthly", members: ["configuration.times", "configuration.occurrence"], required: ["configuration.times", "configuration.occurrence"] },
      ] },
      { path: occurrence("occurrenceType"), ownership: "person_owned", scope: { path: "configuration.type", values: ["Monthly"] }, branches: [
        { value: "DayOfMonth", members: [occurrence("dayOfMonth")], required: [occurrence("dayOfMonth")] },
        { value: "OrdinalWeekday", members: [occurrence("weekIndex"), occurrence("weekday")], required: [occurrence("weekIndex"), occurrence("weekday")] },
      ] },
    ],
  });
}

test("a discriminator inside an object member applies only under the branch of the enclosing one its scope names", async (t) => {
  const compose = composer(await sendingRuntime(t, await corpus(t, schedule())));
  const configured = (type, more) => ({ "body:enabled": true, "body:configuration": { type, startDateTime: "2026-12-01T08:00:00Z", times: ["08:00"], ...more } });
  assert.deepEqual((await compose(configured("Monthly", { occurrence: { occurrenceType: "DayOfMonth", dayOfMonth: 5 } }))).request.body.configuration.occurrence, { occurrenceType: "DayOfMonth", dayOfMonth: 5 });
  assert.deepEqual(await compose(configured("Monthly", { occurrence: { occurrenceType: "DayOfMonth" } })), ["missing_required configuration.occurrence.dayOfMonth"]);
  assert.deepEqual((await compose(configured("Monthly", { occurrence: { occurrenceType: "OrdinalWeekday", weekIndex: "First", weekday: "Monday" } }))).request.body.configuration.occurrence, { occurrenceType: "OrdinalWeekday", weekIndex: "First", weekday: "Monday" });
  assert.deepEqual(await compose(configured("Monthly", { occurrence: { occurrenceType: "OrdinalWeekday", weekIndex: "First", weekday: "Monday", dayOfMonth: 5 } })), ["unknown_member configuration.occurrence.dayOfMonth"]);
  assert.deepEqual(await compose(configured("Monthly", {})), ["missing_required configuration.occurrence"]);
  assert.deepEqual((await compose(configured("Daily", {}))).request.body.configuration.type, "Daily");
  assert.deepEqual(await compose(configured("Daily", { occurrence: { occurrenceType: "DayOfMonth" } })), ["unknown_member configuration.occurrence"]);
  assert.deepEqual(await compose(configured("Daily", { occurrence: { occurrenceType: "DayOfMonth", dayOfMonth: 5 } })), ["unknown_member configuration.occurrence", "unknown_member configuration.occurrence.dayOfMonth"]);
});

function pipeline(discriminators) {
  return writeContract("Pipelines_Create", {
    members: [
      text("mode", true),
      { name: "rules", type: "array", required: false, items: { type: "object", members: [
        text("kind"), text("expression"),
        { name: "target", type: "object", required: false, members: [text("targetType", true), text("table"), text("folder")] },
        { name: "steps", type: "array", required: false, items: { type: "object", members: [text("action", true), text("table")] } },
      ] } },
    ],
    discriminators: discriminators ?? [
      { path: "mode", ownership: "person_owned", branches: [{ value: "Rules", members: ["rules"], required: ["rules"] }, { value: "Manual", members: ["rules"], required: [] }, { value: "None", members: [], required: [] }] },
      { path: "rules[].kind", ownership: "person_owned", scope: { path: "mode", values: ["Rules"] }, branches: [
        { value: "Copy", members: ["rules[].target.targetType"], required: ["rules[].target.targetType"] },
        { value: "Filter", members: ["rules[].expression", "rules[].target.targetType"], required: ["rules[].expression"] },
      ] },
      { path: "rules[].target.targetType", ownership: "person_owned", scope: { path: "rules[].kind", values: ["Copy"] }, branches: [
        { value: "Table", members: ["rules[].target.table"], required: ["rules[].target.table"] },
        { value: "Folder", members: ["rules[].target.folder"], required: ["rules[].target.folder"] },
      ] },
      { path: "rules[].steps[].action", ownership: "person_owned", scope: { path: "rules[].kind", values: ["Copy"] }, branches: [
        { value: "Write", members: ["rules[].steps[].table"], required: ["rules[].steps[].table"] },
        { value: "Skip", members: [], required: [] },
      ] },
    ],
  });
}

test("a scoped discriminator in array elements reads its enclosing value in the same or an enclosing element, through a chain of scopes", async (t) => {
  const compose = composer(await sendingRuntime(t, await corpus(t, pipeline())));
  const given = (mode, ...elements) => ({ "body:mode": mode, "body:rules": elements });
  const accepted = [{ kind: "Copy", target: { targetType: "Table", table: "t-1" } }, { kind: "Filter", expression: "x > 1", target: { targetType: "Table" } }];
  assert.deepEqual((await compose(given("Rules", ...accepted))).request.body.rules, accepted);
  assert.deepEqual(await compose(given("Rules", { kind: "Copy", target: { targetType: "Table" } })), ["missing_required rules[].target.table"]);
  assert.deepEqual(await compose(given("Rules", { kind: "Copy", target: { targetType: "Folder", folder: "f-1", table: "t-1" } })), ["unknown_member rules[].target.table"]);
  assert.deepEqual(await compose(given("Rules", { kind: "Filter", expression: "x > 1", target: { targetType: "Table", table: "t-1" } })), ["unknown_member rules[].target.table"]);
  assert.deepEqual(await compose(given("Rules", { kind: "Copy" })), ["missing_required rules[].target.targetType"]);
  const stepped = [{ kind: "Copy", target: { targetType: "Folder", folder: "f-1" }, steps: [{ action: "Write", table: "t-1" }, { action: "Skip" }] }, { kind: "Filter", expression: "x > 1", steps: [{ action: "Write" }] }];
  assert.deepEqual((await compose(given("Rules", ...stepped))).request.body.rules, stepped);
  assert.deepEqual(await compose(given("Rules", { kind: "Copy", target: { targetType: "Folder", folder: "f-1" }, steps: [{ action: "Skip" }, { action: "Write" }] })), ["missing_required rules[].steps[].table"]);
  assert.deepEqual(await compose(given("Rules", { kind: "Filter", expression: "x > 1", steps: [{ action: "Write", table: "t-1" }] })), ["unknown_member rules[].steps[].table"]);
  const manual = [{ kind: "Copy", target: { targetType: "Table" } }, { kind: "Unlisted", target: { targetType: "Other", table: "t-1" } }];
  assert.deepEqual((await compose(given("Manual", ...manual))).request.body.rules, manual);
  assert.deepEqual((await compose({ "body:mode": "None" })).request.body, { mode: "None" });
  assert.deepEqual(await compose(given("None", { kind: "Copy", target: { targetType: "Table", table: "t-1" } })), ["unknown_member rules"]);
});

test("a discriminator scope must name an earlier discriminator at the same or an enclosing array level, and values it has branches for", async (t) => {
  const refused = async (document) => JSON.parse((await (await offlineRuntime(t, context, await corpus(t, document))).executor.form({ plane: "fabric", id: "70" })).text);
  const unscoped = scopedCredentials();
  const [enclosing, nested] = unscoped.body.discriminators;
  const later = { ...unscoped, body: { ...unscoped.body, discriminators: [{ ...enclosing, scope: { path: nested.path, values: ["Basic"] } }, { ...nested, scope: undefined }] } };
  const kinds = pipeline().body.discriminators;
  const deeper = pipeline([{ ...kinds[1], scope: undefined }, { ...kinds[0], scope: { path: "rules[].kind", values: ["Copy"] } }]);
  for (const document of [later, scopedCredentials({ path: "connectivityType", values: ["ShareableCloud", "Elsewhere"] }), scopedCredentials({ path: "gatewayId", values: ["ShareableCloud"] }), deeper]) {
    const reply = await refused(document);
    assert.equal(reply.code, "operation_contract_invalid");
    assert.equal(reply.reason, checks.discriminator_scope_unresolved);
  }
  assert.equal((await refused(later)).path, "connectivityType");
  assert.equal((await refused(deeper)).path, "mode");
  for (const scope of [{ path: "connectivityType", values: [] }, { path: "connectivityType", values: ["ShareableCloud", "ShareableCloud"] }, { path: "connectivityType", values: cloud, when: "always" }, { path: "connectivityType" }, ["connectivityType"]]) {
    assert.equal((await refused(scopedCredentials(scope))).code, "operation_contract_invalid", JSON.stringify(scope));
  }
});

function scopedRead(t, data) {
  const document = {
    document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Connections_Get", method: "GET", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
    response: { variants: [{
      status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" },
      members: [
        { name: "id", type: "string", always_present: true },
        { name: "connectivityType", type: "string", always_present: true },
        { name: "credentialDetails.credentialType", type: "string", always_present: false },
        { name: "credentialDetails.username", type: "string", always_present: false },
      ],
      discriminators: [
        { path: "connectivityType", ownership: "derived", branches: [
          { value: "OnPremisesGateway", members: ["credentialDetails.credentialType"], required: [] },
          { value: "ShareableCloud", members: ["credentialDetails.credentialType"], required: [] },
        ] },
        { path: "credentialDetails.credentialType", ownership: "derived", scope: { path: "connectivityType", values: ["ShareableCloud"] }, branches: [
          { value: "Basic", members: ["credentialDetails.username"], required: ["credentialDetails.username"] },
          { value: "Anonymous", members: [], required: [] },
        ] },
      ],
    }] },
  };
  return bodyReply(t, document, () => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } }));
}

test("a scoped response discriminator is checked only under the enclosing branches its scope names", async (t) => {
  const read = (connectivityType, credentialDetails) => scopedRead(t, { id: "c-1", connectivityType, credentialDetails });
  assert.deepEqual((await read("ShareableCloud", { credentialType: "Basic", username: "u-1" })).response.data, { id: "c-1", connectivityType: "ShareableCloud", credentialDetails: { credentialType: "Basic", username: "u-1" } });
  assert.equal((await read("ShareableCloud", { credentialType: "Basic" })).code, "response_contract_violation");
  assert.equal((await read("ShareableCloud", { credentialType: "Anonymous", username: "u-1" })).code, "response_contract_violation");
  assert.deepEqual((await read("OnPremisesGateway", { credentialType: "Basic" })).response.data, { id: "c-1", connectivityType: "OnPremisesGateway", credentialDetails: { credentialType: "Basic" } });
  assert.equal((await read("OnPremisesGateway", { credentialType: "Basic", username: "u-1" })).code, "response_contract_violation");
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

async function bodyReply(t, document, response, permissions, projection = {}) {
  const root = await corpus(t, document);
  if (permissions !== undefined) await writeExecutionIdentity(root, "fabric/70", document, permissions);
  await write(root, "fabric/70/evidence.md", "Required Scope: Unrelated.Read.All.");
  const downloads = await mkdtemp(join(tmpdir(), "contract-downloads-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const runtime = await createApiOperationsRuntime({ corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => response() });
  t.after(() => runtime.close());
  const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
  return JSON.parse((await runtime.executor.send({ plane: "fabric", id: "70", operation_sha256: form.operation_sha256, values: {}, ...projection }, context)).text);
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

async function parametersRuntime(t, document, value, files = {}, reply = { status: 200, body: { value } }) {
  const root = await corpus(t, document);
  await write(root, "fabric/70/operation-contract/operation-contract-value-directory.json", { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: "70", members: [] });
  for (const [path, content] of Object.entries(files)) await write(root, path, content);
  const downloads = await mkdtemp(join(tmpdir(), "contract-downloads-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const runtime = await createApiOperationsRuntime({ corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } }) });
  t.after(() => runtime.close());
  return runtime;
}

async function parametersReply(t, value) {
  const runtime = await parametersRuntime(t, parameters, value);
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

test("a deprecated response member loads, reaches the agent through operation_describe and is still read; a malformed one is refused", async (t) => {
  const deprecated = { reason: "Microsoft returns an empty value here and will remove this field from the response.", replacements: [{ plane: "PowerBI", spotultra_id: "52" }, { plane: "PowerBI", spotultra_id: "18" }] };
  const users = (marker) => ({ name: "users", type: "array", always_present: false, items: { type: "object", members: [{ name: "accessRight", type: "string", always_present: false }] }, ...(marker === undefined ? {} : { deprecated: marker }) });
  const withUsers = (marker) => ({ ...parameters, response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: true, items: { type: "object", members: [{ name: "id", type: "string", always_present: true }, users(marker)] } }] }] } });
  const value = [{ id: "1", users: [] }, { id: "2" }];
  const setUp = (document) => parametersRuntime(t, document, value);

  const runtime = await setUp(withUsers(deprecated));
  const form = JSON.parse((await runtime.executor.form({ plane: "fabric", id: "70" })).text);
  assert.equal(form.code, undefined, JSON.stringify(form));
  const read = JSON.parse((await runtime.executor.send({ plane: "fabric", id: "70", operation_sha256: form.operation_sha256, values: {} }, context)).text);
  assert.equal(read.code, undefined, JSON.stringify(read));
  assert.deepEqual(read.response.data.value, value);
  const [{ id }] = runtime.catalog.list();
  const described = await operationHandlers.operation_describe(runtime, { id });
  assert.deepEqual(described.contract.response.variants[0].members[0].items.members[1].deprecated, deprecated);

  const reasonOnly = await setUp(withUsers({ reason: "Empty value." }));
  assert.equal(JSON.parse((await reasonOnly.executor.form({ plane: "fabric", id: "70" })).text).code, undefined);

  const { reason_max_characters: reasonLimit, replacements_max_entries: replacementsLimit } = contractsConfig.bounds.deprecation;
  const longest = "x".repeat(reasonLimit);
  const longestAstral = "😀".repeat(reasonLimit);
  const replacing = (count) => Array.from({ length: count }, (_, index) => ({ plane: "PowerBI", spotultra_id: String(index + 1) }));
  for (const marker of [
    { reason: "Empty.", replacements: replacing(replacementsLimit + 1) },
    true, [], {}, { reason: "" }, { reason: "   " }, { reason: 1 }, { reason: `${longest}x` }, { reason: `${longestAstral}😀` },
    { reason: "Empty.", replacements: [] }, { reason: "Empty.", replacements: {} },
    { reason: "Empty.", replacements: [{ plane: "PowerBI" }] }, { reason: "Empty.", replacements: [{ plane: "PowerBI", spotultra_id: 52 }] },
    { reason: "Empty.", replacements: [{ plane: "PowerBI", spotultra_id: "052" }] }, { reason: "Empty.", replacements: [{ plane: "power bi", spotultra_id: "52" }] },
    { reason: "Empty.", replacements: [{ plane: "PowerBI", spotultra_id: "52", operation: "x" }] }, { reason: "Empty.", replacements: ["PowerBI/52"] },
    { reason: "Empty.", replacements: [{ plane: "PowerBI", spotultra_id: "52" }, { plane: "PowerBI", spotultra_id: "52" }] },
    { reason: "Empty.", replaced_by: [] },
  ]) {
    const refused = JSON.parse((await (await setUp(withUsers(marker))).executor.form({ plane: "fabric", id: "70" })).text);
    assert.equal(refused.code, "operation_contract_invalid", JSON.stringify(marker));
    assert.equal(refused.reason, checks.deprecation_malformed, JSON.stringify(marker));
    assert.equal(refused.path, "users", JSON.stringify(marker));
  }
  for (const marker of [{ reason: longest, replacements: replacing(replacementsLimit) }, { reason: longestAstral }]) {
    const atLimit = JSON.parse((await (await setUp(withUsers(marker))).executor.form({ plane: "fabric", id: "70" })).text);
    assert.equal(atLimit.code, undefined, JSON.stringify(atLimit));
  }

  const formCode = async (document) => JSON.parse((await (await setUp(document)).executor.form({ plane: "fabric", id: "70" })).text).code;
  const marked = (marker) => (marker === undefined ? {} : { deprecated: marker });
  const variant = (document) => document.response.variants[0];
  const withRoot = (marker) => { const document = withUsers(undefined); variant(document).root = { ...variant(document).root, ...marked(marker) }; return document; };
  const withItems = (marker) => { const document = withUsers(undefined); variant(document).members[0].items = { ...variant(document).members[0].items, ...marked(marker) }; return document; };
  const headed = (header) => ({ ...withUsers(undefined), response: { variants: [{ ...variant(withUsers(undefined)), headers: { members: [header] } }] } });
  const withHeader = (marker) => headed({ name: "x-ms-request-id", type: "string", always_present: false, ...marked(marker) });
  const withNestedHeader = (marker) => headed({ name: "x-ms-routing", type: "object", always_present: false, members: [{ name: "region", type: "string", always_present: false, ...marked(marker) }] });
  const scalar = "value[].value";
  const typedAs = (branch, type) => ({ value: branch, members: [scalar], required: [], member_types: [{ path: scalar, type }] });
  const withScalar = (marker) => ({ ...parameters, response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" },
    members: [{ name: "value", type: "array", always_present: true, items: { type: "object", members: [{ name: "dataType", type: "string", always_present: true }, { name: "value", type: "discriminated_scalar", always_present: false, ...marked(marker) }] } }],
    discriminators: [{ path: "value[].dataType", ownership: "derived", branches: [typedAs("Text", "string"), typedAs("Boolean", "boolean")] }] }] } });
  for (const place of [withRoot, withItems, withHeader, withNestedHeader, withScalar]) {
    assert.equal(await formCode(place(undefined)), undefined, place.name);
    assert.equal(await formCode(place(deprecated)), "operation_contract_invalid", place.name);
  }
});

test("a deprecated request field loads, the form shows it, and a call names every deprecated field the request sends", async (t) => {
  const deprecated = { reason: "Microsoft ignores this field when it updates a workspace.", replacements: [{ plane: "PowerBI", spotultra_id: "52" }] };
  const marked = (marker) => (marker === undefined ? {} : { deprecated: marker });
  const sources = (marker) => ({ name: "datasources", type: "array", required: false, items: { type: "object", members: [{ ...text("name"), ...marked(marker) }, text("kind")] } });
  const create = (marker) => writeContract("Things_Create", { members: [text("displayName"), { ...text("note"), ...marked(marker) }, sources(marker)] });
  const setUp = (document) => parametersRuntime(t, document, undefined, {}, { status: 201, body: { id: "t-1" } });
  const request = { plane: "fabric", id: "70" };

  const runtime = await setUp(create(deprecated));
  const form = JSON.parse((await runtime.executor.form(request)).text);
  assert.equal(form.code, undefined, JSON.stringify(form));
  const slot = (key) => form.slots.find((entry) => entry.key === key).descriptor;
  assert.deepEqual(slot("body:note").deprecated, deprecated);
  assert.deepEqual(slot("body:datasources").items.members.find((member) => member.name === "name").deprecated, deprecated);
  assert.equal(Object.hasOwn(slot("body:displayName"), "deprecated"), false);

  const call = async (values) => JSON.parse((await runtime.executor.send({ ...request, values }, context)).text);
  const sent = await call({ "body:displayName": "Sales", "body:note": "n", "body:datasources": [{ name: "a", kind: "Sql" }, { name: "b" }] });
  assert.equal(sent.code, undefined, JSON.stringify(sent));
  assert.deepEqual(sent.deprecated_inputs, [{ input: "body:note", ...deprecated }, { input: "body:datasources[].name", ...deprecated }]);
  const clean = await call({ "body:displayName": "Sales", "body:datasources": [{ kind: "Sql" }] });
  assert.equal(clean.code, undefined, JSON.stringify(clean));
  assert.equal(Object.hasOwn(clean, "deprecated_inputs"), false);

  const refused = JSON.parse((await (await setUp(create({ reason: "" }))).executor.form(request)).text);
  assert.equal(refused.code, "operation_contract_invalid");
  assert.equal(refused.reason, checks.deprecation_malformed);
  assert.equal(refused.path, "note");
});

test("a deprecated enum value stays accepted in requests and responses, and the form shows it apart with the corpus's entry unchanged", async (t) => {
  const retired = { value: "Workspace", reason: "Microsoft is retiring this value as workspaces migrate.", replacement: "Tenant" };
  const enumOf = (deprecated) => ({ id: 1, type: "string", closed: true, values: ["Capacity", "Tenant"], ...(deprecated === undefined ? {} : { deprecated_values: deprecated }) });
  const kinds = { ...parameters, query_parameters: { members: [{ name: "kind", type: "string", required: false, enum_ref: 1 }] }, response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: true, items: { type: "object", members: [{ name: "kind", type: "string", always_present: true, enum_ref: 1 }] } }] }] } };
  const value = [{ kind: "Workspace" }, { kind: "Tenant" }];
  const setUp = (deprecated) => parametersRuntime(t, kinds, value, { "enum/1/enum.json": enumOf(deprecated) });
  const request = { plane: "fabric", id: "70" };

  const runtime = await setUp([retired]);
  const form = JSON.parse((await runtime.executor.form(request)).text);
  const kind = form.slots.find((slot) => slot.key === "query:kind").descriptor;
  assert.deepEqual(kind.permitted_values, ["Capacity", "Tenant"]);
  assert.deepEqual(kind.deprecated_values, [retired]);
  const [{ id }] = runtime.catalog.list();
  const described = await operationHandlers.operation_describe(runtime, { id });
  const describedKind = slotsOf(described.form).find((slot) => slot.key === "query:kind").descriptor;
  assert.equal(Object.hasOwn(describedKind, "deprecated_values"), false);
  assert.equal(describedKind.enum_ref, 1);
  assert.equal(Object.hasOwn(described.contract, "query_parameters"), false);
  assert.deepEqual(described.deprecated_values, { 1: [retired] });
  const asked = JSON.parse((await runtime.executor.send({ ...request, values: { "query:kind": "Workspace" } }, context)).text);
  assert.equal(asked.violations, undefined, JSON.stringify(asked));
  assert.equal(asked.code, undefined, JSON.stringify(asked));
  const unknown = JSON.parse((await runtime.executor.send({ ...request, values: { "query:kind": "Personal" } }, context)).text);
  assert.deepEqual(unknown.violations.map((violation) => violation.code), [requestsConfig.violations.codes.value_not_permitted]);
  const read = JSON.parse((await runtime.executor.send({ ...request, operation_sha256: form.operation_sha256, values: {} }, context)).text);
  assert.equal(read.code, undefined, JSON.stringify(read));
  assert.deepEqual(read.response.data.value, value);

  const currentRuntime = await setUp(undefined);
  const current = JSON.parse((await currentRuntime.executor.form(request)).text);
  assert.equal(Object.hasOwn(current.slots.find((slot) => slot.key === "query:kind").descriptor, "deprecated_values"), false);
  assert.equal(Object.hasOwn(await operationHandlers.operation_describe(currentRuntime, { id }), "deprecated_values"), false);
  const refused = JSON.parse((await (await setUp(undefined)).executor.send({ ...request, values: {} }, context)).text);
  assert.equal(refused.code, "response_contract_violation");

  const { deprecated_reason_max_characters: reasonLimit } = requestsConfig.enums;
  for (const deprecated of [
    [], {}, ["Workspace"], [{ value: "Workspace" }], [{ value: "Workspace", reason: "  " }], [{ value: "Workspace", reason: "x".repeat(reasonLimit + 1) }],
    [{ value: 7, reason: "Retiring." }], [{ value: "Tenant", reason: "Retiring." }], [{ value: "Workspace", reason: "Retiring." }, { value: "Workspace", reason: "Again." }],
    [{ value: "Workspace", reason: "Retiring.", replacement: "Personal" }], [{ value: "Workspace", reason: "Retiring.", replaced_by: "Tenant" }],
  ]) {
    const invalid = JSON.parse((await (await setUp(deprecated)).executor.form(request)).text);
    assert.equal(invalid.code, executionConfig.codes.enum_invalid, JSON.stringify(deprecated));
  }
  const atLimit = JSON.parse((await (await setUp([{ value: "Workspace", reason: "😀".repeat(reasonLimit) }])).executor.form(request)).text);
  assert.equal(atLimit.code, undefined, JSON.stringify(atLimit));

  const planningFor = (document) => createPlanningCorpus({ readText: async () => JSON.stringify(document) });
  const planning = planningFor(enumOf([retired]));
  assert.deepEqual(await planning.enumValues(1), ["Capacity", "Tenant", "Workspace"]);
  assert.deepEqual(enumChoicesView(await planning.enumChoices(1)), { values: ["Capacity", "Tenant"], deprecated_values: [retired] });
  assert.deepEqual(enumChoicesView(await planningFor(enumOf(undefined)).enumChoices(1)), { values: ["Capacity", "Tenant"] });
  const malformed = planningFor(enumOf([{ value: "Tenant", reason: "Retiring." }]));
  assert.deepEqual(await malformed.enumValues(1), []);
  assert.deepEqual(await malformed.enumChoices(1), { values: [] });
});

test("a null optional member and a null array item are accepted and kept; a null always-present member is refused", async (t) => {
  const value = [{ name: "a", allowedValues: null }, { name: "b", allowedValues: [null, "2.0"], details: { kind: null } }, { name: "c" }];
  const accepted = await parametersReply(t, value);
  assert.deepEqual(accepted.response.data.value, value);
  const refused = await parametersReply(t, [{ name: null }]);
  assert.equal(refused.code, "response_contract_violation");
  assert.equal(refused.diagnostic.path, "response:value[0].name");
});

test("a paged list sent under its alias or another case is read, counted and kept; an ambiguous or unrelated list is refused instead of reported empty", async (t) => {
  const withList = (list) => ({ ...paged, response: { variants: [{ ...paged.response.variants[0], members: [list, ...paged.response.variants[0].members.slice(1)] }] } });
  const optional = { ...paged.response.variants[0].members[0], always_present: false };
  const aliased = withList({ ...optional, aliases: ["Value"] });
  const reply = (document, body) => bodyReply(t, document, () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
  const many = Array.from({ length: 150 }, (_, index) => ({ id: String(index) }));

  const read = await reply(aliased, { "@odata.context": "context", Value: many });
  assert.equal(read.code, undefined, JSON.stringify(read).slice(0, 400));
  assert.equal(read.outcome, "completed");
  assert.deepEqual(read.items, { total: many.length, returned: read.response.data.value.length });
  assert.deepEqual(read.response.data.value, many.slice(0, read.items.returned));
  assert.equal(Object.hasOwn(read.response.data, "Value"), false);
  assert.deepEqual(JSON.parse(await readFile(join(read.download.path, read.download.files[0]), "utf8")).Value, many);

  assert.equal((await reply(aliased, { value: [{ id: "1" }], Value: [{ id: "2" }] })).code, "ambiguous_pagination_collection");
  const cased = await reply(withList(optional), { Value: many });
  assert.equal(cased.code, undefined, JSON.stringify(cased).slice(0, 400));
  assert.deepEqual(cased.items, { total: many.length, returned: cased.response.data.value.length });
  assert.equal((await reply(withList(optional), { VALUE: [{ id: "1" }], Value: [{ id: "2" }] })).code, "ambiguous_pagination_collection");
  assert.equal((await reply(withList(optional), { items: many })).code, "misnamed_pagination_collection");
  const pages = [{ value: [{ id: "1" }], ContinuationToken: "next" }, { value: [{ id: "2" }] }];
  const followed = await bodyReply(t, withList(optional), () => new Response(JSON.stringify(pages.shift()), { status: 200, headers: { "content-type": "application/json" } }));
  assert.equal(followed.code, undefined, JSON.stringify(followed).slice(0, 400));
  assert.deepEqual(followed.response.data.value, [{ id: "1" }, { id: "2" }]);
  assert.equal((await reply(withList(optional), { value: many, ContinuationToken: "a", CONTINUATIONTOKEN: "b" })).code, "misnamed_pagination_continuation");
  const empty = await reply(withList(optional), { "@odata.context": "context" });
  assert.equal(empty.code, undefined, JSON.stringify(empty).slice(0, 400));
  assert.equal(empty.outcome, "completed");
});

test("a read with no max_items or max_bytes returns every item untrimmed", async (t) => {
  const many = Array.from({ length: 150 }, (_, index) => ({ id: String(index), name: "x".repeat(200) }));
  const whole = await bodyReply(t, paged, () => new Response(JSON.stringify({ value: many }), { status: 200, headers: { "content-type": "application/json" } }));
  assert.equal(whole.outcome, "completed");
  assert.equal(whole.truncated, false);
  assert.deepEqual(whole.items, { total: many.length, returned: many.length });
  assert.equal(whole.next_step, undefined);
});

test("a read with no max_items or max_bytes returns a list past the former work budget and whole-reply size whole, its download files listed", async (t) => {
  const many = Array.from({ length: 5000 }, (_, index) => ({ id: String(index).padStart(80, "0") }));
  const whole = await bodyReply(t, paged, () => new Response(JSON.stringify({ value: many }), { status: 200, headers: { "content-type": "application/json" } }));
  assert.equal(whole.outcome, "completed");
  assert.equal(whole.truncated, false);
  assert.deepEqual(whole.items, { total: many.length, returned: many.length });
  assert.deepEqual(whole.response.data.value, many);
  assert.ok(Buffer.byteLength(JSON.stringify(whole)) > 262144);
  assert.deepEqual(whole.download.files, ["page-1.json"]);
  assert.equal(whole.download.file_count, undefined);
});

test("a read saves the complete list even when its displayed preview is trimmed", async (t) => {
  const many = Array.from({ length: 150 }, (_, index) => ({ id: String(index) }));
  const finished = await bodyReply(t, paged, () => new Response(JSON.stringify({ value: many }), { status: 200, headers: { "content-type": "application/json" } }), undefined, { max_items: 20 });
  assert.equal(finished.outcome, "completed");
  assert.equal(finished.operation_complete, true);
  assert.equal(finished.result_complete, true);
  assert.equal(finished.stop_reason, "end_of_results");
  assert.equal(finished.truncated, true);
  assert.deepEqual(finished.items, { total: many.length, returned: finished.response.data.value.length });
  assert.ok(finished.items.returned < finished.items.total);
  const saved = JSON.parse(await readFile(join(finished.download.path, finished.download.files[0]), "utf8"));
  assert.deepEqual(saved.value, many);
  let requests = 0;
  const more = await bodyReply(t, paged, () => new Response(JSON.stringify(++requests === 1 ? { value: many, continuationToken: "next" } : { value: [{ id: "last" }] }), { status: 200, headers: { "content-type": "application/json" } }), undefined, { max_items: 20 });
  assert.equal(requests, 2);
  assert.equal(more.outcome, "completed");
  assert.equal(more.operation_complete, true);
  assert.equal(more.result_complete, true);
  assert.equal(more.items.total, many.length + 1);
});

test("a refused call names the delegated scopes Microsoft documents for the operation", async (t) => {
  const permissions = { kind: "required", all_of: [{ any_of: ["Report.ReadWrite.All", "Report.Read.All"] }] };
  const refused = await bodyReply(t, paged, () => new Response(null, { status: 401 }), permissions);
  assert.deepEqual(refused.required_scopes, ["Report.ReadWrite.All", "Report.Read.All"]);
  assert.equal(typeof refused.scope_hint, "string");
  const read = await bodyReply(t, paged, () => new Response(JSON.stringify({ value: [] }), { status: 200, headers: { "content-type": "application/json" } }), permissions);
  assert.equal(read.required_scopes, undefined);
  const unstated = await bodyReply(t, paged, () => new Response(null, { status: 403 }));
  assert.equal(unstated.required_scopes, undefined);
});

test("a required group's enclosing object ends after the last separator, whatever the separator's length", () => {
  assert.equal(enclosingAddress("body:a.b", "."), "body:a.");
  assert.equal(enclosingAddress("body:a", "."), "");
  assert.equal(enclosingAddress("body:a::b::c", "::"), "body:a::b::");
  assert.equal(enclosingAddress("body:a", "::"), "");
});

const anyScalar = (members, parameters) => ({ ...writeContract("Things_Run", { members }), ...(parameters === undefined ? {} : { parameters }) });

test("a member of an array element typed as any scalar takes text, a number or true/false as given and refuses an object; elsewhere the type is refused", async (t) => {
  const element = [{ name: "parameters", type: "array", required: true, items: { type: "object", members: [{ name: "name", type: "string", required: true }, { name: "value", type: "dynamic_scalar", required: true }] } }];
  const runtime = await sendingRuntime(t, await corpus(t, anyScalar(element)));
  const compose = async (value) => built(runtime, { "body:parameters": [{ name: "Region", value }] });
  for (const value of ["west", 25, true]) { const reply = await compose(value); assert.deepEqual(reply.request?.body?.parameters, [{ name: "Region", value }], JSON.stringify(reply).slice(0, 600)); }
  assert.equal((await compose({ v: "west" })).code, "compose_refused");
  const topLevel = [{ name: "value", type: "dynamic_scalar", required: true }];
  const query = [{ name: "value", in: "query", required: false, schema: { type: "dynamic_scalar" } }];
  for (const contract of [anyScalar(topLevel), anyScalar(element, query)]) {
    const elsewhere = await offlineRuntime(t, context, await corpus(t, contract));
    assert.equal(JSON.parse((await elsewhere.executor.form({ plane: "fabric", id: "70" })).text).code, "operation_contract_invalid");
  }
});

test("search and describe expose each contract selector including null flags and empty conditions", async (t) => {
  for (const selector of [{ flag: "beta", value: null }, { flag: "preview", value: "true" }, { conditions: [] },
    { conditions: [{ location: "header", name: "x-source", operator: "absent" }] }]) {
    const root = await corpus(t, { ...contract, selector, response: { variants: [{ ...contract.response.variants[0], members: [member] }] } });
    await write(root, "fabric/70/operation-contract/operation-contract-value-directory.json", {
      document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: "70", members: [],
    });
    await write(root, "fabric/70/operation-contract/operation-contract-value-source.json", {
      document: shape.documents.operation, plane: "Fabric", spotultra_id: "70", rules: "value-source-rules.json", members: [],
    });
    const runtime = await offlineRuntime(t, context, root);
    const signal = new AbortController().signal;
    const search = await operationHandlers.operation_search(runtime, { method: "GET" }, signal);
    assert.deepEqual(search.items[0].selector, selector);
    const result = await operationHandlers.operation_describe(runtime, { id: "fabric/70" }, signal);
    assert.deepEqual(result.selector, selector);
    assert.equal(result.form?.code, undefined);
    assert.equal(result.form.execution_metrics.success, true);
    assert.equal(result.form.response_variants.rows[0][0], 200);
  }
});

test("a malformed contract selector refuses catalog loading", async (t) => {
  for (const selector of [null, {}, { flag: "beta" }, { flag: "beta", value: false },
    { conditions: [{ location: "query", name: "kind", operator: "equals" }] }]) {
    const root = await corpus(t, { ...contract, selector });
    await assert.rejects(offlineRuntime(t, context, root), /Invalid operation selector/u);
  }
});
