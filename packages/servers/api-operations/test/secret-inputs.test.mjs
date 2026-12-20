import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeFixtureOperation, writeCorpusFile as write } from "./support/synthetic-corpus.mjs";
import { requestsConfig, sourcesConfig } from "@spotultra/server-core";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { context, readCorpusJson, sharedRuntime, signal } from "./support/corpus.mjs";
import { formOf, inputEntries, optionalEntries, planOf, questionOf, rowsOf } from "./support/plan-groups.mjs";
import { expandedForm } from "./support/form-replies.mjs";

const secrets = requestsConfig.secrets;
const planningTexts = JSON.parse(await readFile(new URL("../config/planning/texts.json", import.meta.url), "utf8"));
const reply = secrets.reply;
const ADDRESS = "https://app.powerbi.com/groups/me/gateways";
const instruction = secrets.inputs.instruction.join(secrets.guidance.address);
const always = secrets.inputs.when.always;
const address = secrets.inputs.when.address;
const credentials = (name) => `body:credentialDetails.credentials.${name}`;
const connectionSecrets = ["key", "passphrase", "password", "privateKey", "servicePrincipalSecret", "token"].map(credentials);

const withheld = {
  "fabric/16": connectionSecrets.map((key) => [key, always]),
  "fabric/20": connectionSecrets.map((key) => [key, always]),
  "fabric/393": [["body:creationPayload.invitationToken", always]],
  "power-bi/195": [["body:fileUrl", address]],
};
const without = ["power-bi/127", "fabric/15"];

const form = async (id) => expandedForm(await operationHandlers.operation_form(await sharedRuntime(), { id }, signal));
const describe = async (id) => operationHandlers.operation_describe(await sharedRuntime(), { id }, signal);
const notice = (members, named = reply.key) => ({ [reply.members]: members.map(([key, when]) => ({ [named]: key, [reply.when]: when })), [reply.instruction]: instruction, [reply.address]: secrets.guidance.address });
const corpusMembers = (id) => readCorpusJson(...id.split("/"), "operation-contract", "operation-contract-value-source.json").members;
const contractKey = (member) => { const at = member.indexOf(sourcesConfig.addresses.separator); return sourcesConfig.addresses.request_sections[member.slice(0, at)] + member.slice(at); };

test("operation_form states the inputs that take a secret before its slots, by slot key, with the condition, the instruction and the configured address", async () => {
  for (const [id, members] of Object.entries(withheld)) {
    const shown = await form(id);
    assert.deepEqual(shown[reply.secret_inputs], notice(members), id);
    const keys = Object.keys(shown);
    assert.ok(keys.indexOf(reply.secret_inputs) < keys.indexOf("slots"), id);
    assert.equal(shown[reply.secret_inputs][reply.address], ADDRESS);
    assert.ok(shown[reply.secret_inputs][reply.instruction].split("\n").some((line) => line === ADDRESS), id);
    const slots = new Set(shown.slots.map((slot) => slot.key));
    for (const [key, when] of members) assert.equal(slots.has(key), when !== always, `${id} ${key}`);
  }
});

test("the notice tells the client never to ask for a connection's secret in plaintext and lists the kinds of secret one per line", () => {
  const lines = instruction.split("\n");
  assert.ok(/never ask the user for a connection's secret in plaintext, in the conversation or in any other way/iu.test(instruction));
  for (const kind of ["a password", "a key", "a token", "any other secret"]) assert.ok(lines.includes(`- ${kind}`), kind);
  assert.ok(/Power BI service themselves/u.test(instruction));
  for (const line of [...lines, ...address.split("\n")].filter((entry) => entry.startsWith("- "))) assert.equal(line.includes(","), false, line);
});

test("operation_describe states the same notice first, once, and the form it embeds does not repeat it", async () => {
  for (const [id, members] of Object.entries(withheld)) {
    const described = await describe(id);
    assert.equal(Object.keys(described)[0], reply.secret_inputs, id);
    assert.deepEqual(described[reply.secret_inputs], notice(members), id);
    assert.equal(described.form[reply.secret_inputs], undefined, id);
    assert.ok(described.form.slots.rows.length > 0, id);
  }
});

test("the value-source view marks each member that takes a secret, never as something to ask, and otherwise publishes the corpus's members unchanged", async () => {
  for (const [id, members] of Object.entries(withheld)) {
    for (const view of [(await form(id)).value_sources, expandedForm((await describe(id)).form).value_sources]) {
      assert.equal(view.status, "available", id);
      const marked = view.members.filter((entry) => Object.hasOwn(entry, reply.secret_input));
      assert.deepEqual(marked.map((entry) => contractKey(entry.member)).sort(), members.map(([key]) => key).sort(), id);
      for (const entry of marked) {
        const mark = entry[reply.secret_input];
        assert.equal(mark[reply.when], new Map(members).get(contractKey(entry.member)), entry.member);
        assert.equal(mark[reply.says], secrets.inputs.marked.join(reply.secret_inputs));
        assert.match(mark[reply.says], /never ask the user in plaintext/u);
      }
      assert.deepEqual(view.members.map(({ [reply.secret_input]: _mark, ...entry }) => entry), corpusMembers(id), id);
    }
  }
});

test("an operation whose credential input takes a binding, and one with no secret input, show nothing new", async () => {
  for (const id of without) {
    const shown = await form(id);
    const described = await describe(id);
    assert.equal(JSON.stringify([shown, described]).includes(reply.secret_inputs), false, id);
    assert.equal(JSON.stringify([shown, described]).includes(reply.secret_input), false, id);
    assert.deepEqual(shown.value_sources.members, corpusMembers(id), id);
  }
  const binding = (await form("power-bi/127")).slots.find((slot) => slot.key === "body:credentialDetails.credentials");
  assert.equal(binding.descriptor.credential_input.mode, "opaque_binding");
});

const plan = async (operation, answers = {}) => operationHandlers.operation_plan(await sharedRuntime(), { goal: { operations: [operation] }, answers }, signal);

test("a plan states the secret inputs of its steps up front by ref, the question that opens them and the choice not yet open that holds them carry the notice, and optional leaves that choice out while its type is asked", async () => {
  const made = await plan("fabric/16", { "g1/choice:body:": { branch: "ShareableCloud" } });
  const refs = connectionSecrets.map((key) => [`g1/${key}`, always]);
  const sorted = (shown) => ({ ...shown, [reply.members]: [...shown[reply.members]].sort((left, right) => left[reply.ref].localeCompare(right[reply.ref])) });
  assert.deepEqual(sorted(made[reply.secret_inputs]), notice(refs, reply.ref));
  const keys = Object.keys(made);
  assert.ok(keys.indexOf(reply.secret_inputs) < keys.indexOf("questions"));
  assert.ok(questionOf(made, `g1/${credentials("credentialType")}`) !== undefined);
  assert.equal(JSON.stringify(made.questions).includes(reply.secret_inputs), false);
  assert.equal(made.blocked, undefined);
  const built = await buildPlan((await sharedRuntime()).planning, parsePlanRequest({ goal: { operations: ["fabric/16"] }, answers: { "g1/choice:body:": { branch: "ShareableCloud" } } }));
  const opening = built.questions.find((question) => question.ref === `g1/${credentials("credentialType")}`);
  assert.deepEqual(sorted(opening[reply.secret_inputs]), notice(refs, reply.ref));
  for (const question of built.questions.filter((entry) => entry !== opening)) assert.equal(question[reply.secret_inputs], undefined, question.ref);
  const dormant = built.unopened.find((choice) => choice.ref === "g1/choice:body:credentialDetails.credentials");
  assert.deepEqual(sorted(dormant[reply.secret_inputs]), notice(refs, reply.ref));
  assert.equal(optionalEntries(built).some((entry) => entry.ref === dormant.ref), false);
  assert.equal(rowsOf(made.optional).some((row) => row.ref === dormant.ref), false);
});

test("a plan's optional input that takes an address states the condition, and a plan with no secret input shows nothing new", async () => {
  const made = await plan("power-bi/195");
  assert.deepEqual(made[reply.secret_inputs], notice([["g1/body:fileUrl", address]], reply.ref));
  const entries = rowsOf(made.optional);
  const optional = entries.find((entry) => entry.ref === "g1/body:fileUrl");
  for (const entry of entries) assert.equal(formOf(made, entry.ref)[reply.secret_inputs], undefined, entry.ref);
  const internal = optionalEntries(await planOf(await sharedRuntime(), { goal: { operations: ["power-bi/195"] }, answers: {} }));
  assert.deepEqual(internal.find((entry) => entry.ref === "g1/body:fileUrl")[reply.secret_inputs], notice([["g1/body:fileUrl", address]], reply.ref));
  for (const id of ["fabric/15", "power-bi/127"]) assert.equal(JSON.stringify(await plan(id)).includes(reply.secret_inputs), false, id);
});

const rules = (shape) => {
  const lines = ["rule"];
  return {
    document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
    choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, same_record: lines, person: lines, content: lines, basis: "basis",
  };
};
const person = (name, required) => ({ member: `body:${name}`, required, kind: "person", basis: "rule:test", ...(required ? {} : { if_omitted: { documented: false, basis: "rule:test" } }) });
const synthetic = {
  document: "operation-contract", plane: "Fabric", spotultra_id: "91", operation: "Links_CreateLink", method: "POST", path: "/v1/links", host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  body: {
    required: true, root: { type: "object" }, additional_properties_allowed: false,
    members: [
      { name: "displayName", type: "string", required: true },
      { name: "signature", type: "string", required: true, sensitivity: { kind: "credential", when: "always" } },
      { name: "source", type: "string", required: true, format: "uri", sensitivity: { kind: "credential", when: "uri_has_userinfo_or_query" } },
    ],
  },
  response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
};

async function syntheticRuntime(t) {
  const root = await mkdtemp(join(tmpdir(), "secret-inputs-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "secret-inputs-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const shape = sourcesConfig.shape;
  await writeFixtureOperation(root, "fabric/91", synthetic);
  await write(root, "fabric/91/operation-contract/operation-contract-value-source.json", { document: shape.documents.operation, plane: "Fabric", spotultra_id: "91", rules: "value-source-rules.json", members: [person("displayName", true), person("signature", true), person("source", true)] });
  await write(root, "fabric/91/operation-contract/operation-contract-value-directory.json", { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: "91", members: [] });
  await write(root, "fabric/91/what-it-does.md", "---\ncapability: things/links_createlink\npath: /v1/links\n---\n\n## What it does\n\nLinks_CreateLink.\n");
  await write(root, "fabric/91/search-terms.md", "## Search terms\n\n1. Links_CreateLink\n");
  await write(root, "index.json", { ids: { fabric: { 91: { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" } } } });
  await copyServiceDiagnostics(root);
  await write(root, sourcesConfig.layout.rules_file, rules(shape));
  const calls = [];
  const runtime = await createApiOperationsRuntime({ corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async (url) => { calls.push(url); return new Response("{}", { status: 404 }); } });
  t.after(() => runtime.close());
  return { runtime, calls };
}

test("a bodyless operation has no body input and a withheld secret still blocks planning", async (t) => {
  const answers = {
    "g1/path_parameters:workspaceGUID": { id: "aaaaaaaa-0000-4000-8000-000000000001" },
    "g1/path_parameters:itemGUID": { id: "bbbbbbbb-0000-4000-8000-000000000002" },
    "g1/path_parameters:itemRelativePath": { value: "Files/report.csv" },
  };
  const unsent = await operationHandlers.operation_plan(await sharedRuntime(), { goal: { operations: ["onelake/51"] }, answers }, signal);
  assert.equal(unsent.blocked, undefined);
  assert.equal(unsent.runnable, true, JSON.stringify(unsent.questions));
  assert.equal(inputEntries(await planOf(await sharedRuntime(), { goal: { operations: ["onelake/51"] }, answers })).find((input) => input.ref === "g1/body:$root"), undefined);
  const { runtime } = await syntheticRuntime(t);
  const withheldSecret = await operationHandlers.operation_plan(runtime, { goal: { operations: ["fabric/91"] }, answers: {} }, signal);
  assert.equal(rowsOf(withheldSecret.blocked).find((entry) => entry.ref === "g1/body:signature")?.reason, planningTexts.blocked_sensitive);
});

test("a required input that takes a secret is blocked with the notice, a required address input is asked with its condition, and other questions carry nothing", async (t) => {
  const { runtime, calls } = await syntheticRuntime(t);
  const shown = expandedForm(await operationHandlers.operation_form(runtime, { id: "fabric/91" }, signal));
  assert.deepEqual(shown[reply.secret_inputs], notice([["body:signature", always], ["body:source", address]]));
  const made = await operationHandlers.operation_plan(runtime, { goal: { operations: ["fabric/91"] }, answers: {} }, signal);
  assert.equal(made.runnable, false);
  assert.deepEqual(made[reply.secret_inputs], notice([["g1/body:signature", always], ["g1/body:source", address]], reply.ref));
  const blocked = rowsOf(made.blocked).find((entry) => entry.ref === "g1/body:signature");
  assert.deepEqual(blocked, { ref: "g1/body:signature", reason: planningTexts.blocked_sensitive });
  assert.ok(questionOf(made, "g1/body:source") !== undefined && questionOf(made, "g1/body:displayName") !== undefined);
  assert.equal(JSON.stringify([made.questions, made.forms, made.blocked]).includes(reply.secret_inputs), false);
  const built = await planOf(runtime, { goal: { operations: ["fabric/91"] }, answers: {} });
  assert.deepEqual(built.blocked.find((entry) => entry.ref === "g1/body:signature")[reply.secret_inputs], notice([["g1/body:signature", always]], reply.ref));
  assert.deepEqual(built.questions.find((question) => question.ref === "g1/body:source")[reply.secret_inputs], notice([["g1/body:source", address]], reply.ref));
  assert.equal(built.questions.find((question) => question.ref === "g1/body:displayName")[reply.secret_inputs], undefined);
  const view = shown.value_sources.members;
  assert.deepEqual(view.filter((entry) => Object.hasOwn(entry, reply.secret_input)).map((entry) => [entry.member, entry[reply.secret_input][reply.when]]), [["body:signature", always], ["body:source", address]]);
  assert.equal(calls.length, 0);
});
