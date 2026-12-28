import assert from "node:assert/strict";
import test from "node:test";
import { requestsConfig } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";
import { questionOf, rowsOf } from "./support/plan-groups.mjs";
import { apiOperationsErrorResult } from "../dist/src/server/errors.js";
import { refusalFacts, refusedRef } from "./support/refusals.mjs";

const secrets = requestsConfig.secrets;
const codes = requestsConfig.violations.codes;
const errors = requestsConfig.errors;
const SECRET = "Zx9-literal-secret-never-echoed";
const id = "aaaaaaaa-0000-4000-8000-000000000001";
const guidance = { [secrets.reply.instruction]: secrets.guidance.instruction.join(secrets.guidance.address), [secrets.reply.address]: secrets.guidance.address };

const cloud = (credentialType, extra = {}) => ({
  "body:connectivityType": "ShareableCloud", "body:displayName": "Blob store",
  "body:connectionDetails.creationMethod": "AzureBlobs", "body:connectionDetails.type": "AzureBlobs",
  "body:connectionDetails.parameters": [{ dataType: "Text", name: "account", value: "store" }],
  "body:credentialDetails.credentials.credentialType": credentialType,
  "body:credentialDetails.singleSignOnType": "None", "body:credentialDetails.connectionEncryption": "NotEncrypted", "body:credentialDetails.skipTestConnection": false,
  ...extra,
});
const update = (credentialType) => ({ "path:connectionId": id, "body:connectivityType": "ShareableCloud", "body:credentialDetails.credentials.credentialType": credentialType });
const shortcut = { "path:workspaceId": id, "body:displayName": "Mirror", "body:creationPayload.databaseType": "Shortcut", "body:creationPayload.parentEventhouseItemId": id, "body:creationPayload.sourceClusterUri": "https://example.kusto.windows.net", "body:creationPayload.sourceDatabaseName": "Sales" };
const plainFile = { "body:fileUrl": "https://store.blob.core.windows.net/c/big.pbix" };
const importInGroup = { "path:groupId": id, "query:datasetDisplayName": "big.pbix" };
const importOwn = { "query:datasetDisplayName": "big.pbix" };

const shapes = [
  { label: "a scoped credential member given flat", id: "fabric/16", base: cloud("Key"), secret: { "body:credentialDetails.credentials.key": SECRET }, key: "body:credentialDetails.credentials.key" },
  { label: "a scoped credential member given inside its object", id: "fabric/16", base: cloud("Key"), secret: { "body:credentialDetails.credentials": { key: SECRET } }, key: "body:credentialDetails.credentials.key" },
  { label: "a secret member of the chosen branch", id: "fabric/16", base: cloud("Basic", { "body:credentialDetails.credentials.username": "reader" }), secret: { "body:credentialDetails.credentials.password": SECRET }, key: "body:credentialDetails.credentials.password" },
  { label: "a secret member outside the chosen branch", id: "fabric/16", base: cloud("Basic", { "body:credentialDetails.credentials.username": "reader" }), secret: { "body:credentialDetails.credentials.key": SECRET }, key: "body:credentialDetails.credentials.key" },
  { label: "a secret member outside its scope", id: "fabric/16", base: { ...cloud("Key"), "body:connectivityType": "OnPremisesGateway" }, secret: { "body:credentialDetails.credentials.key": SECRET }, key: "body:credentialDetails.credentials.key", unchecked: true },
  { label: "a secret member of an update", id: "fabric/20", base: update("SharedAccessSignature"), secret: { "body:credentialDetails.credentials.token": SECRET }, key: "body:credentialDetails.credentials.token" },
  { label: "a top-level secret member of another operation", id: "fabric/393", base: shortcut, secret: { "body:creationPayload.invitationToken": SECRET }, key: "body:creationPayload.invitationToken" },
  { label: "an address with a query", id: "power-bi/195", base: { ...importInGroup, ...plainFile }, secret: { "body:fileUrl": `https://store.blob.core.windows.net/c/big.pbix?sv=2024&sig=${SECRET}` }, key: "body:fileUrl" },
  { label: "an address with a user and password", id: "power-bi/249", base: { ...importOwn, ...plainFile }, secret: { "body:fileUrl": `https://reader:${SECRET}@store.blob.core.windows.net/c/big.pbix` }, key: "body:fileUrl" },
];

async function setup(t) {
  const calls = [];
  const runtime = await corpusRuntime(t, async (url, init) => {
    calls.push({ url, init, body: init.body === undefined ? undefined : await new Response(init.body).text() });
    return json({ error: { code: "NotStubbed" } }, 404);
  });
  const send = async (operation, values) => {
    const [plane, number] = operation.split("/");
    return JSON.parse((await runtime.executor.send({ plane, id: number, values }, { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" })).text);
  };
  const tool = (operation, input) => operationHandlers.operation_call(runtime, { id: operation, input }, signal);
  return { runtime, calls, send, tool };
}

test("a value given for a secret input is refused as a secret on every operation shape, with the guidance and the configured address, and never echoed", async (t) => {
  const { send, calls } = await setup(t);
  for (const shape of shapes) {
    if (shape.unchecked !== true) assert.equal((await send(shape.id, shape.base)).requests_attempted, 1, shape.label);
    const before = calls.length;
    const refused = await send(shape.id, { ...shape.base, ...shape.secret });
    assert.equal(refused.code, errors.sensitive_input_unsupported, shape.label);
    assert.deepEqual(refused.violations, [{ key: shape.key, path: shape.key.slice(shape.key.indexOf(":") + 1), code: codes.secret_refused }], shape.label);
    assert.deepEqual(refused[secrets.reply.guidance], guidance, shape.label);
    assert.equal(refused[secrets.reply.guidance][secrets.reply.address], "https://app.powerbi.com/groups/me/gateways");
    assert.ok(refused.message.includes(shape.key) && refused.message.includes(secrets.refused), shape.label);
    assert.equal(refused.requests_attempted, 0);
    assert.equal(JSON.stringify(refused).includes(SECRET), false, shape.label);
    assert.equal(calls.length, before, shape.label);
  }
});

test("operation_call returns the secret refusal as its error, with the violation and the guidance beside it", async (t) => {
  const { tool, calls } = await setup(t);
  const reply = await tool("fabric/16", { ...cloud("Key"), "body:credentialDetails.credentials.key": SECRET });
  assert.equal(reply.error.code, errors.sensitive_input_unsupported);
  assert.ok(reply.error.message.includes(secrets.refused));
  assert.deepEqual(reply.violations, [{ key: "body:credentialDetails.credentials.key", path: "credentialDetails.credentials.key", code: codes.secret_refused }]);
  assert.deepEqual(reply[secrets.reply.guidance], guidance);
  assert.equal(reply.requests_attempted, 0);
  assert.equal(JSON.stringify(reply).includes(SECRET), false);
  assert.equal(calls.length, 0);
});

test("a member no contract declares is still unknown, with no guidance", async (t) => {
  const { send, calls } = await setup(t);
  for (const [operation, base, key] of [["fabric/16", cloud("Key"), "body:credentialDetails.credentials.apiKey"], ["fabric/393", shortcut, "body:creationPayload.inviteToken"], ["power-bi/195", importInGroup, "body:fileUri"]]) {
    const refused = await send(operation, { ...base, [key]: SECRET });
    assert.equal(refused.code, errors.compose_refused, key);
    assert.deepEqual(refused.violations.map((violation) => [violation.key, violation.code]), [[key, codes.unknown_member]], key);
    assert.equal(refused[secrets.reply.guidance], undefined, key);
    assert.equal(JSON.stringify(refused).includes(SECRET), false, key);
  }
  assert.equal(calls.length, 0);
});

test("an address without a user or query is sent, and one refused for another reason keeps its bare refusal", async (t) => {
  const { send, calls } = await setup(t);
  const plain = await send("power-bi/195", { ...importInGroup, "body:fileUrl": "https://store.blob.core.windows.net/c/big.pbix" });
  assert.equal(plain.requests_attempted, 1, JSON.stringify(plain));
  assert.equal(JSON.parse(calls[0].body).fileUrl, "https://store.blob.core.windows.net/c/big.pbix");
  const insecure = await send("power-bi/195", { ...importInGroup, "body:fileUrl": "http://store.blob.core.windows.net/c/big.pbix" });
  assert.equal(insecure.code, errors.sensitive_input_unsupported);
  assert.deepEqual(insecure.violations, []);
  assert.equal(insecure[secrets.reply.guidance], undefined);
  assert.equal(calls.length, 1);
});

test("a literal for a credential input that takes a binding keeps its own refusal and remedy, with no guidance", async (t) => {
  const { send, calls } = await setup(t);
  const literal = '{"credentialData":[{"name":"password","value":"' + SECRET + '"}]}';
  const refused = await send("power-bi/127", {
    "path:gatewayId": id, "path:datasourceId": id, "body:credentialDetails.credentials": literal, "body:credentialDetails.credentialType": "Basic",
    "body:credentialDetails.encryptedConnection": "Encrypted", "body:credentialDetails.encryptionAlgorithm": "None", "body:credentialDetails.privacyLevel": "Organizational",
  });
  assert.equal(refused.code, errors.credential_refused);
  assert.deepEqual(refused.violations.map((violation) => violation.code), [codes.credential_refused]);
  assert.ok(refused.message.includes(requestsConfig.credentials.refused));
  assert.equal(refused[secrets.reply.guidance], undefined);
  assert.equal(JSON.stringify(refused).includes(SECRET), false);
  assert.equal(calls.length, 0);
});

const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };
const plan = (runtime, operation, answers) => operationHandlers.operation_plan(runtime, { goal: { operations: [operation] }, answers });
const stated = (value) => ({ value });

test("an answer for a secret input is refused in the plan and when a run starts, with the guidance and without the value", async (t) => {
  const { runtime, calls } = await setup(t);
  const answers = [
    ["fabric/16", { "g1/body:credentialDetails.credentials.key": stated(SECRET) }, "g1/body:credentialDetails.credentials.key"],
    ["fabric/16", { "g1/choice:body:": { branch: "OnPremisesGateway" }, "g1/body:credentialDetails.credentials.key": stated(SECRET) }, "g1/body:credentialDetails.credentials.key"],
    ["fabric/393", { "g1/body:creationPayload.invitationToken": stated(SECRET) }, "g1/body:creationPayload.invitationToken"],
    ["power-bi/195", { "g1/body:fileUrl": stated(`https://store.blob.core.windows.net/c/big.pbix?sig=${SECRET}`) }, "g1/body:fileUrl"],
  ];
  for (const [operation, given, ref] of answers) {
    for (const attempt of [plan(runtime, operation, given), settledRun(runtime, { goal: { operations: [operation] }, answers: given}, signal)]) {
      const refused = await refusal(attempt);
      assert.equal(refused?.code, "answers_refused", ref);
      assert.ok(refused.message.includes(secrets.refused), ref);
      assert.deepEqual(refusalFacts(refused), { violations: [{ ref, code: codes.secret_refused }], [secrets.reply.guidance]: guidance }, ref);
      assert.deepEqual(apiOperationsErrorResult(refused).error, { code: "answers_refused", message: refused.message, refused_answers: refused.details.refused_answers }, ref);
      assert.equal(JSON.stringify([refused.message, refused.details]).includes(SECRET), false, ref);
    }
  }
  assert.equal(calls.length, 0);
});

test("the plan still takes an address without a secret, and an answer for a ref the plan does not have is still unknown", async (t) => {
  const { runtime } = await setup(t);
  const taken = await plan(runtime, "power-bi/195", { "g1/body:fileUrl": stated("https://store.blob.core.windows.net/c/big.pbix") });
  assert.equal(questionOf(taken, "g1/body:fileUrl"), undefined);
  const unknown = await refusal(plan(runtime, "fabric/16", { "g1/body:credentialDetails.credentials.apiKey": stated(SECRET) }));
  assert.equal(unknown?.code, "answers_refused");
  assert.deepEqual(Object.keys(unknown.details), ["reply"]);
  assert.equal(refusedRef(unknown), "g1/body:credentialDetails.credentials.apiKey");
  const shown = apiOperationsErrorResult(unknown);
  assert.equal(refusedRef(shown.error), "g1/body:credentialDetails.credentials.apiKey");
  assert.ok(rowsOf(shown.valid_refs).length > 0 && rowsOf(shown.valid_refs).every((entry) => entry.ref !== "g1/body:credentialDetails.credentials.apiKey"));
  assert.equal(JSON.stringify([unknown.message, unknown.details]).includes(SECRET), false);
});
