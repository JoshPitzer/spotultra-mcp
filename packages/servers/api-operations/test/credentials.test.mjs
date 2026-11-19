import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { context, corpusRuntime, json, signal } from "./support/corpus.mjs";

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
    assert.equal(composed.code, "credential_binding_unavailable", credentials + " " + JSON.stringify(composed));
    assert.equal(JSON.stringify(composed).includes(credentials), false);
  }
  const sha = runtime.catalog.entry("power-bi/127").contract_sha256;
  const tool = await operationHandlers.operation_compose(runtime, { id: "power-bi/127", operation_sha256: sha, input: update(secrets[0]) }, signal);
  assert.equal(tool.code, "credential_binding_unavailable", JSON.stringify(tool));
  assert.equal(tool.requests_attempted, 0);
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
    "",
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
    assert.equal(composed.code, "credential_binding_unavailable", credentials.slice(0, 80) + " " + JSON.stringify(composed));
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
    assert.equal((await compose("124", create(credentials))).code, "credential_binding_unavailable", credentials);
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
    assert.equal(composed.code, "compose_refused", JSON.stringify(composed));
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
