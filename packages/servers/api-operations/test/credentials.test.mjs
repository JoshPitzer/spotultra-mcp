import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { context, corpusRuntime, json, readCorpusJson, signal } from "./support/corpus.mjs";
import { requestsConfig } from "@spotultra/server-core";

const credentialsConfig = requestsConfig.credentials;
const bindingShaped = new RegExp(credentialsConfig.binding_name.source, credentialsConfig.binding_name.flags);
const refusedCode = (value) => typeof value === "string" && value.length <= credentialsConfig.binding_name_max_bytes && bindingShaped.test(value) ? "credential_binding_unavailable" : "credential_refused";
const gateway = "aaaaaaaa-0000-4000-8000-000000000001";
const datasource = "bbbbbbbb-0000-4000-8000-000000000001";
const sso = '{"credentialData":[]}';
const environment = "SPOTULTRA_TEST_CREDENTIAL_LEAF_RULE";

const update = (credentials, extra = {}) => ({
  "path:gatewayId": gateway, "path:datasourceId": datasource,
  "body:credentialDetails.credentials": credentials,
  "body:credentialDetails.credentialType": "OAuth2",
  "body:credentialDetails.encryptedConnection": "Encrypted",
  "body:credentialDetails.encryptionAlgorithm": "None",
  "body:credentialDetails.privacyLevel": "Organizational",
  "body:credentialDetails.useCallerAADIdentity": true,
  "body:credentialDetails.useEndUserOAuth2Credentials": true,
  ...extra,
});

const create = (credentials) => ({
  "path:gatewayId": gateway,
  "body:dataSourceType": "Sql",
  "body:connectionDetails": '{"server":"example.database.windows.net","database":"Sales"}',
  "body:dataSourceName": "Sales",
  "body:credentialDetails.credentials": credentials,
  "body:credentialDetails.credentialType": "OAuth2",
  "body:credentialDetails.encryptedConnection": "Encrypted",
  "body:credentialDetails.encryptionAlgorithm": "None",
  "body:credentialDetails.privacyLevel": "Organizational",
});

async function setup(t, extra = {}) {
  const calls = [];
  const runtime = await corpusRuntime(t, async (url, init) => { calls.push({ url, init }); return json({ error: { code: "NotStubbed" } }, 404); }, extra);
  const compose = async (id, values) => JSON.parse((await runtime.executor.compose({ plane: "power-bi", id, values }, context)).text);
  return { runtime, calls, compose };
}

async function withBinding(t, secret) {
  const root = await mkdtemp(join(tmpdir(), "credential-bindings-"));
  await writeFile(join(root, "credential-bindings.json"), JSON.stringify({ bindings: { "gateway-oauth": { environment, encoding: "utf8" } } }));
  const previous = process.env[environment];
  process.env[environment] = secret;
  t.after(async () => {
    if (previous === undefined) delete process.env[environment]; else process.env[environment] = previous;
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("a secret-free credentials value for single sign-on composes and is sent unchanged", async (t) => {
  const { runtime, calls, compose } = await setup(t);
  const composed = await compose("127", update(sso));
  assert.equal(composed.code, undefined, JSON.stringify(composed));
  assert.deepEqual(composed.request.body, {
    credentialDetails: {
      credentials: sso, credentialType: "OAuth2", encryptedConnection: "Encrypted", encryptionAlgorithm: "None",
      privacyLevel: "Organizational", useCallerAADIdentity: true, useEndUserOAuth2Credentials: true,
    },
  });
  const sha = runtime.catalog.entry("power-bi/127").contract_sha256;
  const tool = await operationHandlers.operation_compose(runtime, { id: "power-bi/127", operation_sha256: sha, input: update(sso) }, signal);
  assert.equal(tool.error, undefined, JSON.stringify(tool));
  assert.equal(typeof tool.digest, "string");
  assert.equal(tool.request.body.credentialDetails.credentials, sso);
  assert.equal(calls.length, 0);
});

test("the form's credential input says which values are given as they are", async (t) => {
  const { runtime } = await setup(t);
  const described = await operationHandlers.operation_describe(runtime, { id: "power-bi/127" }, signal);
  const slot = described.form.slots.find((candidate) => candidate.key === "body:credentialDetails.credentials");
  assert.equal(slot.descriptor.credential_input.mode, "opaque_binding");
  assert.equal(slot.descriptor.credential_input.accepts, credentialsConfig.accepts);
});

test("other secret-free spellings compose: whitespace, Anonymous's empty credentialData, an entry with an empty value and an empty secret member", async (t) => {
  const { compose, calls } = await setup(t);
  for (const credentials of [
    '{ "credentialData" : [ ] }',
    '{"credentialData":""}',
    '{"credentialData":null}',
    '{"credentialData":[{"name":"accessToken","value":""}]}',
    '{"credentialData":[],"password":""}',
    '{"credentialData":[],"encryptedCredentials":null}',
  ]) {
    const composed = await compose("127", update(credentials));
    assert.equal(composed.code, undefined, credentials + " " + JSON.stringify(composed));
    assert.equal(composed.request.body.credentialDetails.credentials, credentials);
  }
  assert.equal(calls.length, 0);
});

test("each kind of secret leaf filled in by the agent is refused before any request", async (t) => {
  const { runtime, compose, calls } = await setup(t);
  const secrets = [
    '{"credentialData":[{"name":"accessToken","value":"abc"}]}',
    '{"credentialData":[{"name":"username","value":"ana"},{"name":"password","value":"hunter2"}]}',
    '{"credentialData":[{"name":"key","value":"k-123"}]}',
    '{"credentialData":[{"name":"servicePrincipalSecret","value":"s3cret"}]}',
    '{"credentialData":[{"name":"username","value":"ana"}]}',
    '{"credentialData":[{"name":"accessToken","value":0}]}',
    '{"credentialData":[{"name":"accessToken","value":{"jwt":"abc"}}]}',
    '{"credentialData":[],"password":"hunter2"}',
    '{"credentialData":[],"Passphrase":"open sesame"}',
    '{"credentialData":[],"accountKey":"k-123"}',
    '{"credentialData":[],"refresh_token":"r-1"}',
    '{"credentialData":[],"clientSecret":"s"}',
    '{"credentialData":[],"sasToken":"sv=2024&sig=x"}',
    '{"credentialData":[],"sas":"sv=2024&sig=x"}',
    '{"credentialData":[],"privateKey":"-----BEGIN PRIVATE KEY-----"}',
    '{"credentialData":[],"encryptedCredentials":"AAAA"}',
    '{"credentialData":[],"signature":"x"}',
    '{"credentialData":[],"certificate":{"pem":"x"}}',
    '{"credentialData":[],"password":["x"]}',
  ];
  for (const credentials of secrets) {
    const composed = await compose("127", update(credentials));
    assert.equal(composed.code, refusedCode(credentials), credentials + " " + JSON.stringify(composed));
    assert.equal(JSON.stringify(composed).includes(credentials), false);
  }
  const sha = runtime.catalog.entry("power-bi/127").contract_sha256;
  const tool = await operationHandlers.operation_compose(runtime, { id: "power-bi/127", operation_sha256: sha, input: update(secrets[0]) }, signal);
  assert.equal(tool.code, "credential_refused", JSON.stringify(tool));
  assert.equal(tool.requests_attempted, 0);
  assert.equal(calls.length, 0);
});

test("an empty credentials value with the caller's identity composes, shows as empty and is sent unchanged", async (t) => {
  const sent = [];
  const runtime = await corpusRuntime(t, async (url, init) => { sent.push(JSON.parse(init.body)); return json(undefined, 200); });
  const caller = update("", { "body:credentialDetails.useEndUserOAuth2Credentials": false });
  const sha = runtime.catalog.entry("power-bi/127").contract_sha256;
  const composed = await operationHandlers.operation_compose(runtime, { id: "power-bi/127", operation_sha256: sha, input: caller }, signal);
  assert.equal(composed.error, undefined, JSON.stringify(composed));
  assert.equal(composed.request.body.credentialDetails.credentials, "");
  assert.equal(composed.request.body.credentialDetails.useCallerAADIdentity, true);
  const again = await operationHandlers.operation_compose(runtime, { id: "power-bi/127", operation_sha256: sha, input: caller }, signal);
  assert.equal(again.request.body.credentialDetails.credentials, "");
  const result = await operationHandlers.operation_send(runtime, { digest: composed.digest }, signal);
  assert.equal(result.error, undefined, JSON.stringify(result));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].credentialDetails.credentials, "");
  assert.equal(sent[0].credentialDetails.credentialType, "OAuth2");
  assert.equal(sent[0].credentialDetails.useCallerAADIdentity, true);
});

test("next to an accepted empty value, secret-bearing and token-shaped credentials are still refused and a binding still resolves", async (t) => {
  const stored = '{"credentialData":[{"name":"accessToken","value":"stored-token-value"}]}';
  const root = await withBinding(t, stored);
  const { compose, calls } = await setup(t, { user_root: root });
  assert.equal((await compose("127", update(""))).code, undefined);
  for (const credentials of [
    '{"credentialData":[{"name":"accessToken","value":"abc"}]}',
    "eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJodHRwczovL2RhdGFiYXNlLndpbmRvd3MubmV0In0.c2lnbmF0dXJl",
    " ",
  ]) {
    const composed = await compose("127", update(credentials));
    assert.equal(composed.code, refusedCode(credentials), credentials);
    assert.equal(composed.request, undefined);
  }
  const bound = await compose("127", update("gateway-oauth"));
  assert.deepEqual(bound.request.body.credentialDetails.credentials, { binding: "gateway-oauth", redacted: true, decoded_bytes: Buffer.byteLength(stored) });
  const created = await compose("124", create(""));
  assert.equal(created.code, undefined, JSON.stringify(created));
  assert.equal(created.request.body.credentialDetails.credentials, "");
  assert.equal(calls.length, 0);
});

test("credentials text that cannot be parsed, has an unexpected shape or carries an unknown member is refused", async (t) => {
  const { compose, calls } = await setup(t);
  for (const credentials of [
    "hunter2",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc",
    '{"credentialData":[]',
    '"abc"',
    "123",
    "[]",
    "null",
    " ",
    '{"credentialData":{}}',
    '{"credentialData":[{"name":"accessToken"}],"extra":1}',
    '{"credentialData":["abc"]}',
    '{"credentialData":[{"name":"sk-live-abc","value":""}]}',
    '{"credentialData":[{"name":"accessToken","value":"","note":"abc"}]}',
    '{"credentialData":[],"username":"ana"}',
    '{"credentialData":[],"keyVault":{"secretName":"x"}}',
    '{"credentialData":[{"name":"password","value":"hunter2"}],"credentialData":[]}',
    '{"credentialData":[],"\\u0070assword":""}',
    '{"credentialData":[],"password":"\\u0000"}',
    "x".repeat(5000),
  ]) {
    const composed = await compose("127", update(credentials));
    assert.equal(composed.code, refusedCode(credentials), credentials.slice(0, 80) + " " + JSON.stringify(composed));
  }
  const notText = await compose("127", update({ credentialData: [] }));
  assert.notEqual(notText.code, undefined);
  assert.equal(notText.request, undefined);
  assert.equal(calls.length, 0);
});

test("a credential binding still sends its stored bytes and never shows them", async (t) => {
  const stored = '{"credentialData":[{"name":"accessToken","value":"stored-token-value"}]}';
  const root = await withBinding(t, stored);
  const { runtime, compose, calls } = await setup(t, { user_root: root });
  const composed = await compose("127", update("gateway-oauth"));
  assert.equal(composed.code, undefined, JSON.stringify(composed));
  assert.deepEqual(composed.request.body.credentialDetails.credentials, { binding: "gateway-oauth", redacted: true, decoded_bytes: Buffer.byteLength(stored) });
  assert.equal(JSON.stringify(composed).includes("stored-token-value"), false);
  const created = await compose("124", create("gateway-oauth"));
  assert.equal(created.code, undefined, JSON.stringify(created));
  assert.equal(created.request.body.credentialDetails.credentials.binding, "gateway-oauth");
  assert.equal(JSON.stringify(created).includes("stored-token-value"), false);
  const missing = await compose("127", update("no-such-binding"));
  assert.equal(missing.code, "credential_binding_unavailable");
  const sha = runtime.catalog.entry("power-bi/127").contract_sha256;
  const tool = await operationHandlers.operation_compose(runtime, { id: "power-bi/127", operation_sha256: sha, input: update("gateway-oauth") }, signal);
  assert.equal(tool.error, undefined, JSON.stringify(tool));
  assert.equal(JSON.stringify(tool).includes("stored-token-value"), false);
  assert.equal(calls.length, 0);
});

test("the other operation with a bound credential refuses secret literals and takes secret-free ones the same way", async (t) => {
  const { compose, calls } = await setup(t);
  const free = await compose("124", create(sso));
  assert.equal(free.code, undefined, JSON.stringify(free));
  assert.equal(free.request.body.credentialDetails.credentials, sso);
  for (const credentials of ['{"credentialData":[{"name":"accessToken","value":"abc"}]}', '{"credentialData":[{"name":"password","value":"hunter2"}]}', "hunter2"]) {
    assert.equal((await compose("124", create(credentials))).code, refusedCode(credentials), credentials);
  }
  assert.equal(calls.length, 0);
});

test("a credential member without a binding mode is still refused whatever its content", async (t) => {
  const { runtime, calls } = await setup(t);
  const base = { "path:workspaceId": gateway, "body:displayName": "Mirror", "body:creationPayload.databaseType": "Shortcut", "body:creationPayload.parentEventhouseItemId": datasource, "body:creationPayload.sourceClusterUri": "https://example.kusto.windows.net", "body:creationPayload.sourceDatabaseName": "Sales" };
  const compose = async (values) => JSON.parse((await runtime.executor.compose({ plane: "fabric", id: "393", values }, context)).text);
  const without = await compose(base);
  assert.equal(without.code, undefined, JSON.stringify(without));
  for (const token of ["abc", sso]) {
    const composed = await compose({ ...base, "body:creationPayload.invitationToken": token });
    assert.equal(composed.code, "sensitive_input_unsupported", JSON.stringify(composed));
    assert.deepEqual(composed.violations.map((violation) => violation.code), ["secret_refused"]);
    assert.equal(composed.request, undefined);
  }
  assert.equal(calls.length, 0);
});

test("the secret-free body reaches the wire unchanged and a bound secret reaches it as its stored bytes", async (t) => {
  const stored = '{"credentialData":[{"name":"accessToken","value":"stored-token-value"}]}';
  const root = await withBinding(t, stored);
  const sent = [];
  const runtime = await corpusRuntime(t, async (url, init) => { sent.push(JSON.parse(init.body)); return json(undefined, 200); }, { user_root: root });
  const sha = runtime.catalog.entry("power-bi/127").contract_sha256;
  for (const credentials of [sso, "gateway-oauth"]) {
    const composed = await operationHandlers.operation_compose(runtime, { id: "power-bi/127", operation_sha256: sha, input: update(credentials) }, signal);
    assert.equal(composed.error, undefined, JSON.stringify(composed));
    const result = await operationHandlers.operation_send(runtime, { digest: composed.digest }, signal);
    assert.equal(JSON.stringify(result).includes("stored-token-value"), false);
  }
  assert.deepEqual(sent.map((body) => body.credentialDetails.credentials), [sso, stored]);
  assert.equal(sent[0].credentialDetails.useCallerAADIdentity, true);
  assert.equal(sent[0].credentialDetails.useEndUserOAuth2Credentials, true);
});

const credentialRef = "g1/body:credentialDetails.credentials";
const planWith = (runtime, answers = {}) => operationHandlers.operation_plan(runtime, { goal: { operations: ["power-bi/127"], need: { said: "let the report use the data source as the caller" } }, answers });
const credentialAnswer = (value) => ({ [credentialRef]: { value, from: "person", said: `use ${value} for the credentials` } });
const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };

test("the plan's credential question declares every accepted form with the form's own text", async (t) => {
  const { runtime } = await setup(t);
  const plan = await planWith(runtime);
  const question = plan.questions.find((candidate) => candidate.ref === credentialRef);
  assert.notEqual(question, undefined);
  assert.equal(question.answer_forms.credential, credentialsConfig.accepts);
  assert.equal(question.answer_forms.credential_binding_name_only, undefined);
  assert.match(question.answer_forms.credential, /an empty value/u);
  assert.match(question.answer_forms.credential, /binding's name/u);
});

test("the plan takes an empty value, a secret-free value and an available binding's name for a credential input", async (t) => {
  const root = await withBinding(t, '{"credentialData":[{"name":"accessToken","value":"stored-token-value"}]}');
  const { runtime, calls } = await setup(t, { user_root: root });
  for (const value of ["", sso, "gateway-oauth"]) {
    const plan = await planWith(runtime, credentialAnswer(value));
    assert.equal(plan.questions.some((candidate) => candidate.ref === credentialRef), false, value);
    assert.equal(JSON.stringify(plan).includes("stored-token-value"), false);
  }
  assert.equal(calls.length, 0);
});

test("the plan refuses a credential value composition would refuse, without repeating it", async (t) => {
  const root = await withBinding(t, '{"credentialData":[{"name":"accessToken","value":"stored-token-value"}]}');
  const { runtime, calls } = await setup(t, { user_root: root });
  for (const value of [
    "   ",
    '{"credentialData":[{"name":"accessToken","value":"abc"}]}',
    "eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJodHRwczovL2RhdGFiYXNlLndpbmRvd3MubmV0In0.c2lnbmF0dXJl",
    "no-such-binding",
  ]) {
    const refused = await refusal(planWith(runtime, credentialAnswer(value)));
    assert.equal(refused?.code, "answer_form_invalid", value);
    assert.match(refused.message, /cannot be sent for this credential input/u, value);
    assert.ok(refused.message.includes(credentialsConfig.refused), value);
    assert.deepEqual(refused.details, { violations: [{ ref: credentialRef, code: "credential_refused" }] }, value);
    if (value.trim()) assert.equal(refused.message.includes(value), false, value);
  }
  assert.equal(calls.length, 0);
});

const corpusInstruction = (id, member) => readCorpusJson("power-bi", id, "operation-contract", "operation-contract-value-directory.json").members.find((record) => record.member === member).instruction;

test("a credential input carries the corpus's own instruction on the form, in describe and in the plan question", async (t) => {
  const { runtime } = await setup(t);
  for (const id of ["127", "124"]) {
    const expected = corpusInstruction(id, "body:credentialDetails.credentials");
    const described = await operationHandlers.operation_describe(runtime, { id: `power-bi/${id}` }, signal);
    assert.equal(described.form.value_sources.status, "available");
    assert.equal(described.form.instructions, undefined);
    const slot = described.form.slots.find((candidate) => candidate.key === "body:credentialDetails.credentials");
    assert.equal(slot.descriptor.credential_input.instruction, expected, id);
    assert.equal(slot.descriptor.credential_input.accepts, credentialsConfig.accepts);
    const other = described.form.slots.find((candidate) => candidate.key === "body:credentialDetails.credentialType");
    assert.equal(other.descriptor.credential_input, undefined);
  }
  const plan = await planWith(runtime);
  const question = plan.questions.find((candidate) => candidate.ref === credentialRef);
  assert.equal(question.answer_forms.credential, credentialsConfig.accepts);
  assert.equal(question.answer_forms.credential_instruction, corpusInstruction("127", "body:credentialDetails.credentials"));
});

test("a credential value composition refuses names why in its violations", async (t) => {
  const { compose, calls } = await setup(t);
  for (const credentials of ["   ", '{"credentialData":[{"name":"accessToken","value":"abc"}]}', "no-such-binding"]) {
    const composed = await compose("127", update(credentials));
    assert.equal(composed.code, refusedCode(credentials), credentials);
    assert.deepEqual(composed.violations, [{ key: "body:credentialDetails.credentials", path: "credentialDetails.credentials", code: "credential_refused" }], credentials);
    assert.ok(composed.message.includes(credentialsConfig.refused), credentials);
    assert.ok(composed.message.includes("body:credentialDetails.credentials"), credentials);
    assert.equal(JSON.stringify(composed).includes("abc"), false);
  }
  assert.equal(calls.length, 0);
});

test("a refused credential value gives the same reason on a single call as in the plan, without repeating the value", async (t) => {
  const { runtime, calls } = await setup(t);
  const sha = runtime.catalog.entry("power-bi/127").contract_sha256;
  const secret = '{"credentialData":[{"name":"accessToken","value":"abc"}]}';
  const tool = await operationHandlers.operation_compose(runtime, { id: "power-bi/127", operation_sha256: sha, input: update(secret) }, signal);
  assert.equal(tool.error.code, "credential_refused");
  assert.ok(tool.error.message.includes(credentialsConfig.refused), tool.error.message);
  assert.equal(tool.message, undefined);
  assert.equal(JSON.stringify(tool).includes("abc"), false);
  const refused = await refusal(planWith(runtime, credentialAnswer(secret)));
  assert.ok(refused.message.includes(credentialsConfig.refused), refused.message);
  assert.equal(calls.length, 0);
});

test("the server's credential text names no operation's meaning and points to the input's instruction", () => {
  assert.equal(credentialsConfig.accepts.includes("single sign-on"), false);
  assert.match(credentialsConfig.accepts, /instruction/u);
});

test("a value that cannot be a binding name is refused as such, a binding name that does not resolve as unavailable, on both paths", async (t) => {
  const { runtime, compose, calls } = await setup(t);
  const longToken = "eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9." + "a".repeat(200) + ".c2lnbmF0dXJl";
  for (const [value, code] of [["   ", "credential_refused"], ['{"credentialData":[{"name":"password","value":"x"}]}', "credential_refused"], [longToken, "credential_refused"], ["no-such-binding", "credential_binding_unavailable"]]) {
    const composed = await compose("127", update(value));
    assert.equal(composed.code, code, value.slice(0, 40));
    assert.deepEqual(composed.violations.map((violation) => violation.code), ["credential_refused"]);
    assert.equal(JSON.stringify(composed).includes(value.trim() || "\u0001"), false);
    const refused = await refusal(planWith(runtime, credentialAnswer(value)));
    assert.equal(refused.code, "answer_form_invalid");
    assert.deepEqual(refused.details.violations.map((violation) => violation.code), ["credential_refused"]);
  }
  assert.equal(calls.length, 0);
});

test("the inputs beside a credential input carry the corpus's instruction on the form and in the plan; inputs elsewhere do not", async (t) => {
  const { runtime } = await setup(t);
  const directory = (id) => readCorpusJson("power-bi", id, "operation-contract", "operation-contract-value-directory.json").members;
  for (const id of ["127", "124"]) {
    const described = await operationHandlers.operation_describe(runtime, { id: `power-bi/${id}` }, signal);
    for (const slot of described.form.slots) {
      const record = directory(id).find((entry) => entry.member === slot.key.replace(/^path:/u, "path_parameters:"));
      if (slot.descriptor.credential_input !== undefined) assert.equal(slot.instruction, undefined, slot.key);
      else if (slot.key.startsWith("body:credentialDetails.")) assert.equal(slot.instruction, record.instruction, slot.key);
      else assert.equal(slot.instruction, undefined, slot.key);
    }
  }
  const plan = await planWith(runtime);
  const flag = plan.optional.find((entry) => entry.ref === "g1/body:credentialDetails.useEndUserOAuth2Credentials");
  assert.equal(flag.instruction, directory("127").find((entry) => entry.member === "body:credentialDetails.useEndUserOAuth2Credentials").instruction);
  const caller = plan.optional.find((entry) => entry.ref === "g1/body:credentialDetails.useCallerAADIdentity");
  assert.equal(caller.instruction, directory("127").find((entry) => entry.member === "body:credentialDetails.useCallerAADIdentity").instruction);
  const required = plan.questions.find((entry) => entry.ref === "g1/body:credentialDetails.privacyLevel");
  assert.equal(required.answer_forms.instruction, directory("127").find((entry) => entry.member === "body:credentialDetails.privacyLevel").instruction);
  const other = await operationHandlers.operation_describe(runtime, { id: "power-bi/126" }, signal);
  assert.equal(other.form.slots.some((slot) => slot.instruction !== undefined), false);
});
