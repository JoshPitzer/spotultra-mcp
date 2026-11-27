import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { contractsConfig, executionConfig, executorSettings, loadOperationContractJson, requestsConfig } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { context, corpusRuntime, json, readCorpusJson, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";

const sqlToken = requestsConfig.sql_token;
const sqlTokenSend = executionConfig.sql_token;
const grammar = contractsConfig.grammar;

const marker = sqlToken.marker;
const SQL = "eyJTUUxGQUtFIn0.c3FsLXRva2VuLWZha2UtcGF5bG9hZA.U0lHTkFUVVJFLVNRTA";
const id = "00000000-0000-0000-0000-000000000000";
const leaks = (value) => JSON.stringify(value).includes(SQL) || JSON.stringify(value).includes("U0lHTkFUVVJFLVNRTA");

async function setup(t, reply = () => new Response(null, { status: 200 }), resourceToken = () => SQL) {
  const sent = [];
  const acquired = [];
  const state = { reply };
  const runtime = await corpusRuntime(t, async (url, init) => { sent.push({ url: String(url), body: init.body, headers: init.headers }); return state.reply(); }, {
    credentials: { acquire: async (resource) => { acquired.push(resource); return resource === "sql" ? resourceToken() : "test-token"; } },
  });
  const sha = (operation) => runtime.catalog.entry(operation).contract_sha256;
  const compose = (operation, input) => operationHandlers.operation_compose(runtime, { id: operation, operation_sha256: sha(operation), input }, signal);
  const send = (digest, options) => operationHandlers.operation_send(runtime, { digest, ...options }, signal);
  return { runtime, sent, acquired, state, compose, send };
}

const update = (credentials, extra = {}) => ({
  "path:gatewayId": id, "path:datasourceId": id, "body:credentialDetails.credentials": credentials,
  "body:credentialDetails.encryptedConnection": "Encrypted", "body:credentialDetails.encryptionAlgorithm": "None", "body:credentialDetails.privacyLevel": "Organizational", ...extra,
});
const exportTo = (powerBi, paginated, extra = {}) => ({
  "path:groupId": id, "path:reportId": id, "body:format": "PDF",
  ...(powerBi === undefined ? {} : { "body:powerBIReportConfiguration.identities": powerBi }),
  ...(paginated === undefined ? {} : { "body:paginatedReportConfiguration.identities": paginated }), ...extra,
});
const accepted = () => json({ id: "job", status: "NotStarted", echo: SQL }, 202);

function contract(operation) {
  return readCorpusJson("power-bi", operation, "operation-contract", "operation-contract.json");
}

function loads(document) {
  try { loadOperationContractJson(JSON.stringify(document), executorSettings.contract); return true; } catch { return false; }
}

function identityBlob(document, list) {
  return document.body.members.find((member) => member.name === list).items.members.find((member) => member.name === "identityBlob.value");
}

test("control 1: the loader takes a sql_token declaration only where the format allows it", () => {
  const exportContract = contract("207");
  assert.equal(loads(exportContract), true);
  const credentials = contract("127");
  assert.equal(loads(credentials), true);
  const noTemplateToken = structuredClone(credentials);
  noTemplateToken.body.members.find((member) => member.name === "credentialDetails.credentials").credential_input.sql_token.template = { credentialData: [] };
  assert.equal(loads(noTemplateToken), false);
  const twoTokens = structuredClone(credentials);
  twoTokens.body.members.find((member) => member.name === "credentialDetails.credentials").credential_input.sql_token.template = { a: grammar.sql_token_template_token, b: grammar.sql_token_template_token };
  assert.equal(loads(twoTokens), false);
  const missingSet = structuredClone(credentials);
  missingSet.body.members.find((member) => member.name === "credentialDetails.credentials").credential_input.sql_token.sets.push({ member: "credentialDetails.noSuchMember", value: true });
  assert.equal(loads(missingSet), false);
  const wrongType = structuredClone(credentials);
  wrongType.body.members.find((member) => member.name === "credentialDetails.credentials").credential_input.sql_token.sets[0].value = true;
  assert.equal(loads(wrongType), false);
  const missingAbsent = structuredClone(exportContract);
  identityBlob(missingAbsent, "powerBIReportConfiguration.identities").credential_input.sql_token.absent = ["noSuchMember"];
  assert.equal(loads(missingAbsent), false);
  const withoutDeclaration = structuredClone(exportContract);
  delete identityBlob(withoutDeclaration, "paginatedReportConfiguration.identities").credential_input.sql_token;
  assert.equal(loads(withoutDeclaration), false);
  const withoutSensitivity = structuredClone(exportContract);
  delete identityBlob(withoutSensitivity, "paginatedReportConfiguration.identities").sensitivity;
  assert.equal(loads(withoutSensitivity), false);
  const unknownKey = structuredClone(exportContract);
  identityBlob(unknownKey, "paginatedReportConfiguration.identities").credential_input.sql_token.host = "example.com";
  assert.equal(loads(unknownKey), false);
  const inPath = structuredClone(exportContract);
  inPath.path_parameters.members[0] = { ...inPath.path_parameters.members[0], sensitivity: { kind: "credential", when: "always" }, credential_input: { mode: "sql_token", max_decoded_bytes: 4096, sql_token: { encoding: "token" } } };
  assert.equal(loads(inPath), false);
});

test("control 1: every declared field in the corpus is one of the eleven, and the form names the marker on each", async (t) => {
  const { runtime } = await setup(t);
  const expected = new Map([
    ["power-bi/127", ["credentialDetails.credentials"]],
    ["power-bi/4", ["identities", "datasourceIdentities"]],
    ...["144", "148", "173", "199", "208"].map((operation) => [`power-bi/${operation}`, ["identities"]]),
    ["power-bi/207", ["powerBIReportConfiguration.identities", "paginatedReportConfiguration.identities"]],
    ["power-bi/280", ["powerBIReportConfiguration.identities", "paginatedReportConfiguration.identities"]],
  ]);
  const found = new Map();
  for (const entry of runtime.catalog.list().filter((candidate) => candidate.retired === undefined)) {
    const form = JSON.parse((await runtime.executor.form({ plane: entry.provider, id: entry.reference_id })).text);
    const holds = (descriptor) => descriptor !== undefined && (descriptor.credential_input?.sql_token !== undefined || holds(descriptor.items) || (descriptor.members ?? []).some(holds));
    const slots = (form.slots ?? []).filter((slot) => holds(slot.descriptor)).map((slot) => slot.name);
    if (slots.length) found.set(entry.id, slots);
  }
  assert.deepEqual([...found.entries()].sort(), [...expected.entries()].sort());
  const described = await operationHandlers.operation_describe(runtime, { id: "power-bi/207" }, signal);
  const slot = described.form.slots.find((candidate) => candidate.key === "body:paginatedReportConfiguration.identities");
  assert.deepEqual(slot.descriptor.items.members.find((member) => member.name === "identityBlob.value").credential_input.sql_token, { marker, says: sqlToken.says, present: ["username"] });
});

test("control 2: the token reaches only the wire, inside the declared field, and never the preview, digest or reply", async (t) => {
  const { compose, send, sent, acquired } = await setup(t);
  const composed = await compose("power-bi/127", update(marker));
  assert.equal(composed.error, undefined, JSON.stringify(composed));
  assert.deepEqual(composed.request.body.credentialDetails.credentials, sqlToken.preview);
  assert.equal(leaks(composed), false);
  assert.deepEqual(acquired.filter((resource) => resource === "sql"), []);
  const reply = await send(composed.digest);
  assert.equal(reply.error, undefined, JSON.stringify(reply));
  assert.equal(leaks(reply), false);
  assert.deepEqual(acquired.filter((resource) => resource === "sql"), ["sql"]);
  const wire = JSON.parse(sent.at(-1).body);
  assert.deepEqual(JSON.parse(wire.credentialDetails.credentials), { credentialData: [{ name: "accessToken", value: SQL }] });
  assert.equal(String(sent.at(-1).body).includes(sqlToken.placeholder), false);
  const again = await compose("power-bi/127", update(marker));
  assert.equal(again.digest === composed.digest, false);
  assert.deepEqual(again.request, composed.request);
});

test("control 2: a reply that repeats the token is scrubbed, and an error carries Microsoft's text without the token", async (t) => {
  const { compose, send, state } = await setup(t, accepted);
  const exported = await compose("power-bi/207", exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }]));
  assert.equal(exported.error, undefined, JSON.stringify(exported));
  const reply = await send(exported.digest, { wait_for_completion: false });
  assert.equal(reply.http_status, 202);
  assert.equal(leaks(reply), false);
  state.reply = () => json({ error: { code: "Bad", message: `MICROSOFT-OWN-TEXT ${SQL}` } }, 400, { "x-echo": SQL });
  const failed = await compose("power-bi/207", exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }]));
  const refused = await send(failed.digest);
  assert.equal(refused.error.code, "sql_token_service_refused");
  assert.equal(refused.http_status, 400);
  assert.equal(refused.request_attempted, true);
  assert.equal(refused.error_message, `MICROSOFT-OWN-TEXT ${sqlTokenSend.withheld}`);
  assert.equal(leaks(refused), false);
  state.reply = () => new Response(new Uint8Array([0xff, 0xfe, 0xfd]), { status: 400, headers: { "content-type": "application/json" } });
  const binary = await compose("power-bi/207", exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }]));
  const opaque = await send(binary.digest);
  assert.equal(opaque.error.code, "sql_token_service_refused");
  assert.equal(opaque.http_status, 400);
  assert.equal(opaque.error_text, undefined);
  state.reply = () => new Response(`plain ${SQL}`, { status: 200, headers: { "content-type": "text/plain" } });
  const odd = await compose("power-bi/207", exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }]));
  const unreadable = await send(odd.digest);
  assert.equal(unreadable.error.code, "sql_token_response_refused");
  assert.equal(leaks(unreadable), false);
});

test("control 2: a value holding the placeholder text is refused, and nothing is fetched", async (t) => {
  const { compose, sent } = await setup(t);
  const smuggled = await compose("power-bi/207", exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker }, customData: sqlToken.placeholder }]));
  assert.equal(smuggled.error.code, "sql_token_refused");
  assert.equal(sent.length, 0);
});

test("control 2: the fill is refused without a usable token, too large a token, or the application identity", async (t) => {
  const oversized = await setup(t, accepted, () => `${"a".repeat(5000)}.b.c`);
  const big = await oversized.compose("power-bi/127", update(marker));
  assert.equal((await oversized.send(big.digest)).error.code, "sql_token_too_large");
  assert.equal(oversized.sent.length, 0);
  const malformed = await setup(t, accepted, () => "not a token");
  const bad = await malformed.compose("power-bi/127", update(marker));
  assert.equal((await malformed.send(bad.digest)).error.code, "sql_token_unavailable");
  assert.equal(malformed.sent.length, 0);
});

test("control 3: the corpus's settings for power-bi/127 are sent with the fill and a different stated value is refused", async (t) => {
  const { compose, send, sent } = await setup(t);
  const composed = await compose("power-bi/127", update(marker));
  assert.equal(composed.request.body.credentialDetails.credentialType, "OAuth2");
  assert.equal(composed.request.body.credentialDetails.useEndUserOAuth2Credentials, true);
  assert.equal(composed.request.body.credentialDetails.useCallerAADIdentity, false);
  await send(composed.digest);
  const wire = JSON.parse(sent.at(-1).body).credentialDetails;
  assert.deepEqual([wire.credentialType, wire.useEndUserOAuth2Credentials, wire.useCallerAADIdentity], ["OAuth2", true, false]);
  for (const extra of [{ "body:credentialDetails.useEndUserOAuth2Credentials": false }, { "body:credentialDetails.useCallerAADIdentity": true }, { "body:credentialDetails.credentialType": "Basic" }]) {
    const refused = await compose("power-bi/127", update(marker, extra));
    assert.equal(refused.error.code, "sql_token_refused", JSON.stringify(extra));
    assert.equal(refused.violations[0].code, "sql_token_condition");
  }
  const stated = await compose("power-bi/127", update(marker, { "body:credentialDetails.credentialType": "OAuth2", "body:credentialDetails.useEndUserOAuth2Credentials": true }));
  assert.equal(stated.error, undefined, JSON.stringify(stated));
});

test("control 3: a Power BI report identity with a username is refused with the fill, a paginated one is not", async (t) => {
  const { compose, sent } = await setup(t, accepted);
  const named = await compose("power-bi/207", exportTo([{ username: "user@example.com", identityBlob: { value: marker } }]));
  assert.equal(named.error.code, "sql_token_refused");
  assert.equal(named.violations[0].path, "powerBIReportConfiguration.identities[0].username");
  const unnamed = await compose("power-bi/280", { "path:reportId": id, "body:format": "PDF", "body:powerBIReportConfiguration.identities": [{ identityBlob: { value: marker } }] });
  assert.equal(unnamed.error, undefined, JSON.stringify(unnamed));
  const paginated = await compose("power-bi/207", exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }]));
  assert.equal(paginated.error, undefined, JSON.stringify(paginated));
  assert.equal(sent.length, 0);
});

test("control 4: a typed value in any declared field is refused, the export lists included", async (t) => {
  const { compose, sent } = await setup(t, accepted);
  for (const value of [SQL, "anything", ""]) {
    for (const input of [exportTo(undefined, [{ identityBlob: { value } }]), exportTo([{ identityBlob: { value } }])]) {
      const refused = await compose("power-bi/207", input);
      assert.equal(refused.error.code, "credential_refused", value);
      assert.equal(leaks(refused), false);
    }
    const embed = await compose("power-bi/173", { "path:groupId": id, "path:datasetId": id, "body:identities": [{ identityBlob: { value }, datasets: [id] }] });
    assert.equal(embed.error.code, "credential_refused", value);
  }
  const typed = await compose("power-bi/127", update(SQL));
  assert.equal(typed.error?.code === undefined, false);
  assert.equal(leaks(typed), false);
  assert.equal(sent.length, 0);
});

test("the embed operations fill the identity and never return the embed token", async (t) => {
  const { compose, send, sent } = await setup(t, () => json({ token: "EMBED.TOKEN.VALUE", tokenId: id, expiration: "2026-01-01T00:00:00Z" }));
  const composed = await compose("power-bi/173", { "path:groupId": id, "path:datasetId": id, "body:identities": [{ identityBlob: { value: marker }, datasets: [id] }] });
  assert.equal(composed.error, undefined, JSON.stringify(composed));
  const reply = await send(composed.digest);
  assert.equal(JSON.stringify(reply).includes("EMBED.TOKEN.VALUE"), false);
  assert.equal(String(sent.at(-1).body).includes(SQL), true);
});

test("a plan takes the marker as the answer for a declared field and names the fill on its question", async (t) => {
  const { runtime } = await setup(t);
  const plan = (answers) => operationHandlers.operation_plan(runtime, { goal: { operations: ["power-bi/127"], need: { said: "turn on single sign-on with my own token" } }, answers });
  const asked = await plan({});
  const question = asked.questions.find((candidate) => candidate.ref === "g1/body:credentialDetails.credentials");
  assert.deepEqual(question.answer_forms.sql_token, { marker, says: sqlToken.says });
  const answered = await plan({ "g1/body:credentialDetails.credentials": { value: marker, from: "person", said: "fill in my token" } });
  assert.equal(answered.questions.some((candidate) => candidate.ref === "g1/body:credentialDetails.credentials"), false);
  assert.equal(leaks(answered), false);
});

test("the planned path's confirmation re-composes to the same digest, so a run's approval holds across the fill", async (t) => {
  const { runtime } = await setup(t);
  const target = { plane: "power-bi", id: "127", values: update(marker) };
  const first = await runtime.executor.invoker.compose(target);
  const second = await runtime.executor.invoker.compose(target);
  assert.equal(first.composed.sha256, second.composed.sha256);
  assert.equal(leaks(first), false);
  runtime.executor.invoker.release(first.composed);
  runtime.executor.invoker.release(second.composed);
  assert.equal(typeof context.tenant_id, "string");
});

const workspace = "11111111-1111-4111-8111-111111111111";
const report = "22222222-2222-4222-8222-222222222222";
const gateway = "33333333-3333-4333-8333-333333333333";
const datasource = "44444444-4444-4444-8444-444444444444";
const lists = {
  "/v1.0/myorg/groups": { value: [{ id: workspace, name: "Sales" }] },
  [`/v1.0/myorg/groups/${workspace}/reports`]: { value: [{ id: report, name: "Weekly", reportType: "PaginatedReport" }] },
  "/v1.0/myorg/gateways": { value: [{ id: gateway, name: "Cloud", type: "Resource" }] },
  [`/v1.0/myorg/gateways/${gateway}/datasources`]: { value: [{ id: datasource, gatewayId: gateway, datasourceName: "Sales", datasourceType: "Sql" }] },
};

async function wireServer(t) {
  const received = [];
  let exportStatusPath;
  const server = createServer((request, response) => {
    const chunks = [];
    const path = new URL(request.url, "http://local").pathname;
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ method: request.method, path, declared: request.headers["content-length"], body: Buffer.concat(chunks) });
      if (request.method === "GET") {
        if (path === exportStatusPath || lists[path]) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(lists[path] ?? { id: "job", status: "Succeeded" }));
        } else if (path === `${exportStatusPath}/file`) {
          response.writeHead(200, { "content-type": "application/pdf" });
          response.end("%PDF-1.4");
        } else {
          response.writeHead(404);
          response.end();
        }
        return;
      }
      if (request.url.includes("/gateways/")) { response.writeHead(200); response.end(); return; }
      if (request.url.includes("GenerateToken")) { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ token: "EMBED.TOKEN.VALUE", tokenId: id, expiration: "2026-01-01T00:00:00Z" })); return; }
      exportStatusPath = path.replace(/\/ExportTo$/u, "/exports/job");
      response.writeHead(202, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "job", status: "NotStarted" }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const local = `http://127.0.0.1:${server.address().port}`;
  const forward = async (url, init) => globalThis.fetch(local + new URL(String(url)).pathname, { ...init, signal: AbortSignal.timeout(5000) });
  return { received, forward };
}

test("item 1: the bytes written to the wire match the length declared with them, for both encodings", async (t) => {
  const { received, forward } = await wireServer(t);
  const runtime = await corpusRuntime(t, forward, { credentials: { acquire: async (resource) => resource === "sql" ? SQL : "test-token" } });
  const sha = (operation) => runtime.catalog.entry(operation).contract_sha256;
  const cases = [
    ["power-bi/127", update(marker), (body) => JSON.parse(JSON.parse(body).credentialDetails.credentials).credentialData[0].value],
    ["power-bi/207", exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }]), (body) => JSON.parse(body).paginatedReportConfiguration.identities[0].identityBlob.value],
    ["power-bi/280", { "path:reportId": id, "body:format": "PDF", "body:powerBIReportConfiguration.identities": [{ datasets: [id], identityBlob: { value: marker } }] }, (body) => JSON.parse(body).powerBIReportConfiguration.identities[0].identityBlob.value],
    ["power-bi/173", { "path:groupId": id, "path:datasetId": id, "body:identities": [{ username: "user@example.com", datasets: [id], identityBlob: { value: marker } }] }, (body) => JSON.parse(body).identities[0].identityBlob.value],
    ["power-bi/4", { "body:datasets": [{ id }], "body:datasourceIdentities": [{ identityBlob: marker, datasources: [{ datasourceType: "Sql", connectionDetails: { server: "server.database.windows.net", database: "sales" } }] }] }, (body) => JSON.parse(body).datasourceIdentities[0].identityBlob],
  ];
  for (const [operation, input, read] of cases) {
    const composed = await operationHandlers.operation_compose(runtime, { id: operation, operation_sha256: sha(operation), input }, signal);
    assert.equal(composed.error, undefined, JSON.stringify(composed));
    const before = received.length;
    const reply = await operationHandlers.operation_send(runtime, { digest: composed.digest }, signal);
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    const writes = received.slice(before).filter((entry) => entry.method !== "GET");
    assert.equal(writes.length, 1, operation);
    const [wire] = writes;
    if (wire.path.endsWith("/ExportTo")) {
      const statusPath = wire.path.replace(/\/ExportTo$/u, "/exports/job");
      assert.ok(received.slice(before).some((entry) => entry.method === "GET" && entry.path === statusPath), operation);
    }
    assert.equal(Number(wire.declared), wire.body.byteLength, operation);
    assert.equal(read(wire.body.toString("utf8")), SQL, operation);
    assert.equal(wire.body.toString("utf8").includes(sqlToken.placeholder), false, operation);
    assert.equal(wire.body.toString("utf8").split(SQL).length - 1, 1, operation);
    assert.equal(leaks(reply), false);
    assert.equal(JSON.stringify(reply).includes("EMBED.TOKEN.VALUE"), false);
    assert.equal(JSON.stringify(composed.request.headers).toLowerCase().includes("content-length"), false, operation);
  }
});

test("item 1: a planned run fills each kind of declared field at send, after a confirmation that shows only the redaction", async (t) => {
  const { received, forward } = await wireServer(t);
  const runtime = await corpusRuntime(t, forward, { credentials: { acquire: async (resource) => resource === "sql" ? SQL : "test-token" } });
  const person = (said, rest) => ({ from: "person", said, ...rest });
  const runs = [
    [{ operations: ["power-bi/207"], need: { said: `export Weekly as me, workspace ${workspace}, report ${report}` } }, {
      "g1/path_parameters:groupId": person(`workspace ${workspace}`, { id: workspace }),
      "g1/path_parameters:reportId": person(`report ${report}`, { id: report }),
      "g1/body:format": person("as PDF", { value: "PDF" }),
      "g1/body:paginatedReportConfiguration.identities": person("as me, user@example.com", { each: [{ username: "user@example.com", identityBlob: { value: marker } }] }),
    }, "/ExportTo", (body) => JSON.parse(body).paginatedReportConfiguration.identities[0].identityBlob.value],
    [{ operations: ["power-bi/127"], need: { said: `turn on single sign-on for gateway ${gateway} data source ${datasource} with my token` } }, {
      "g1/path_parameters:gatewayId": person(`gateway ${gateway}`, { id: gateway }),
      "g1/path_parameters:datasourceId": person(`data source ${datasource}`, { id: datasource }),
      "g1/body:credentialDetails.credentials": person("fill my token", { value: marker }),
      "g1/body:credentialDetails.encryptedConnection": person("Encrypted", { value: "Encrypted" }),
      "g1/body:credentialDetails.encryptionAlgorithm": person("None", { value: "None" }),
      "g1/body:credentialDetails.privacyLevel": person("Organizational", { value: "Organizational" }),
    }, "/datasources/", (body) => JSON.parse(JSON.parse(body).credentialDetails.credentials).credentialData[0].value],
  ];
  for (const [goal, answers, path, read] of runs) {
    const plan = await operationHandlers.operation_plan(runtime, { goal, answers });
    assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
    const pending = await settledRun(runtime, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
    assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending));
    assert.equal(JSON.stringify(pending).includes(sqlToken.preview.sql_token), true);
    assert.equal(/content-length/iu.test(JSON.stringify(pending.confirmation)), false);
    assert.equal(leaks(pending), false);
    const before = received.length;
    const done = await settledRun(runtime, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
    assert.equal(done.status, "completed", JSON.stringify(done));
    assert.equal(leaks(done), false);
    const write = received.slice(before).find((entry) => entry.method !== "GET" && entry.path.includes(path));
    assert.notEqual(write, undefined, path);
    assert.equal(Number(write.declared), write.body.byteLength, path);
    assert.equal(read(write.body.toString("utf8")), SQL, path);
  }
  const sent = JSON.parse(received.find((entry) => entry.path.includes("/datasources/") && entry.method !== "GET").body.toString("utf8")).credentialDetails;
  assert.deepEqual([sent.credentialType, sent.useEndUserOAuth2Credentials, sent.useCallerAADIdentity], ["OAuth2", true, false]);
});

test("item 1: the plan fixes the settings the fill declares and refuses a different stated one", async (t) => {
  const { runtime } = await setup(t);
  const goal = { operations: ["power-bi/127"], need: { said: "turn on single sign-on with my token" } };
  const fill = { "g1/body:credentialDetails.credentials": { from: "person", said: "fill my token", value: marker } };
  const asked = await operationHandlers.operation_plan(runtime, { goal, answers: fill });
  assert.equal(asked.questions.some((question) => question.ref === "g1/body:credentialDetails.credentialType"), false);
  const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };
  const refused = await refusal(operationHandlers.operation_plan(runtime, { goal, answers: { ...fill, "g1/body:credentialDetails.credentialType": { from: "person", said: "Basic", value: "Basic" } } }));
  assert.equal(refused?.code, "answer_form_invalid");
  assert.deepEqual(refused.details.violations.map((violation) => violation.code), ["sql_token_condition"]);
});

test("item 2: a paginated export identity must give username with the fill, a Power BI report identity must not", async (t) => {
  const { compose, sent } = await setup(t, accepted);
  const unnamed = await compose("power-bi/207", exportTo(undefined, [{ identityBlob: { value: marker } }]));
  assert.equal(unnamed.error.code, "sql_token_refused");
  assert.equal(unnamed.violations[0].path, "paginatedReportConfiguration.identities[0].username");
  assert.equal(unnamed.violations[0].code, "sql_token_condition");
  const named = await compose("power-bi/207", exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }]));
  assert.equal(named.error, undefined, JSON.stringify(named));
  assert.equal(sent.length, 0);
});

test("item 2: a filled failure returns Microsoft's code, message and body with every copy of the token withheld", async (t) => {
  const { compose, send, state } = await setup(t, accepted);
  for (const code of ["InvalidRequest", "SomeOtherCode", `Bad ${SQL}`]) {
    state.reply = () => json({ error: { code, message: `MICROSOFT-OWN-TEXT ${SQL}` } }, 400, { "x-ms-error-code": SQL });
    const composed = await compose("power-bi/127", update(marker));
    const refused = await send(composed.digest);
    assert.equal(refused.error.code, "sql_token_service_refused");
    assert.equal(refused.error.message, sqlTokenSend.messages.service_refused);
    assert.equal(refused.http_status, 400);
    assert.equal(refused.request_attempted, true);
    assert.equal(refused.error_code, code.split(SQL).join(sqlTokenSend.withheld));
    assert.equal(refused.error_message, `MICROSOFT-OWN-TEXT ${sqlTokenSend.withheld}`);
    assert.equal(refused.error_text.includes("MICROSOFT-OWN-TEXT"), true);
    assert.equal(leaks(refused), false);
  }
  state.reply = () => new Response(null, { status: 400, headers: { "x-ms-error-code": `Header ${SQL}` } });
  const empty = await compose("power-bi/127", update(marker));
  const headerOnly = await send(empty.digest);
  assert.equal(headerOnly.error_code, `Header ${sqlTokenSend.withheld}`);
  assert.equal(leaks(headerOnly), false);
});

test("item 2: a successful reply that holds the token is scrubbed before anything reads it", async (t) => {
  const { compose, send } = await setup(t, () => json({ id: SQL, status: "NotStarted", reportName: `report ${SQL}` }, 202, { "x-echo": SQL }));
  const composed = await compose("power-bi/207", exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }]));
  const reply = await send(composed.digest, { wait_for_completion: false });
  assert.equal(reply.http_status, 202);
  assert.equal(leaks(reply), false);
  assert.equal(reply.status_read.id, "power-bi/212");
  assert.equal(reply.status_read.input["path:exportId"], sqlTokenSend.withheld);
});

test("item 3: a plan refuses a typed value in a declared field inside a list, without repeating it, and takes the marker in either key form", async (t) => {
  const { runtime } = await setup(t);
  const plan = (element) => operationHandlers.operation_plan(runtime, { goal: { operations: ["power-bi/207"], need: { said: "export the report as me" } }, answers: {
    "g1/body:paginatedReportConfiguration.identities": { from: "person", said: "export the report as me", each: [element] },
  } });
  const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };
  for (const element of [{ username: "user@example.com", identityBlob: { value: SQL } }, { username: "user@example.com", "identityBlob.value": SQL }]) {
    const refused = await refusal(plan(element));
    assert.equal(refused?.code, "answer_form_invalid", JSON.stringify(element));
    assert.deepEqual(refused.details.violations.map((violation) => violation.code), ["credential_refused"]);
    assert.ok(refused.message.includes(sqlToken.refused), refused.message);
    assert.equal(refused.message.includes(SQL), false);
    assert.equal(refused.message.includes("U0lHTkFUVVJFLVNRTA"), false);
  }
  for (const element of [{ username: "user@example.com", identityBlob: { value: marker } }, { username: "user@example.com", "identityBlob.value": marker }]) {
    const accepted = await plan(element);
    assert.equal(leaks(accepted), false);
  }
});

test("item 4: the placeholder text is refused anywhere in a request, with or without a fill", async (t) => {
  const { compose, sent } = await setup(t, accepted);
  for (const input of [
    exportTo(undefined, undefined, { "body:paginatedReportConfiguration.locale": sqlToken.placeholder }),
    exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }], { "body:paginatedReportConfiguration.locale": sqlToken.placeholder }),
    { ...exportTo(undefined, undefined), "path:reportId": sqlToken.placeholder },
  ]) {
    const refused = await compose("power-bi/207", input);
    assert.equal(refused.error?.code === undefined, false, JSON.stringify(input));
  }
  const withoutPath = await compose("power-bi/207", exportTo(undefined, undefined, { "body:paginatedReportConfiguration.locale": sqlToken.placeholder }));
  assert.equal(withoutPath.error.code, "sql_token_refused");
  assert.equal(sent.length, 0);
});

test("item 5: the request and approval digests of a filled request are the same across compositions and whatever the token", async (t) => {
  const digests = [];
  for (const token of [SQL, "eyJPVEhFUiJ9.b3RoZXItcGF5bG9hZA.T1RIRVItU0lH"]) {
    const { runtime } = await setup(t, accepted, () => token);
    for (let round = 0; round < 2; round += 1) {
      const attempt = await runtime.executor.invoker.compose({ plane: "power-bi", id: "207", values: exportTo(undefined, [{ username: "user@example.com", identityBlob: { value: marker } }]), review: { key: "item", state: {}, signal, withinBudget: () => true, authenticateBlocks: false } });
      assert.equal(attempt.error, undefined, JSON.stringify(attempt.error));
      digests.push([attempt.composed.sha256, attempt.composed.review_sha256]);
      runtime.executor.invoker.release(attempt.composed);
    }
  }
  assert.equal(new Set(digests.map(([request]) => request)).size, 1);
  assert.equal(new Set(digests.map(([, review]) => review)).size, 1);
});

test("the plan refuses a fill whose list element misses a member the declaration needs or holds one it forbids", async (t) => {
  const { runtime } = await setup(t);
  const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };
  const plan = (list, element) => operationHandlers.operation_plan(runtime, { goal: { operations: ["power-bi/207"], need: { said: "export the report as me" } }, answers: {
    [`g1/body:${list}`]: { from: "person", said: "export the report as me, user@example.com", each: [element] },
  } });
  const unnamed = await refusal(plan("paginatedReportConfiguration.identities", { identityBlob: { value: marker } }));
  assert.equal(unnamed?.code, "answer_form_invalid");
  assert.deepEqual(unnamed.details.violations, [{ ref: "g1/body:paginatedReportConfiguration.identities[].username", code: "sql_token_condition" }]);
  const named = await refusal(plan("powerBIReportConfiguration.identities", { username: "user@example.com", identityBlob: { value: marker } }));
  assert.equal(named?.code, "answer_form_invalid");
  assert.deepEqual(named.details.violations, [{ ref: "g1/body:powerBIReportConfiguration.identities[].username", code: "sql_token_condition" }]);
  assert.equal(await refusal(plan("paginatedReportConfiguration.identities", { username: "user@example.com", identityBlob: { value: marker } })), undefined);
  assert.equal(await refusal(plan("powerBIReportConfiguration.identities", { identityBlob: { value: marker } })), undefined);
  assert.equal(await refusal(plan("paginatedReportConfiguration.identities", { username: "user@example.com" })), undefined);
});

test("item 6: a plan refuses the placeholder text in an ordinary field, a field inside a list and a credential field, without repeating it", async (t) => {
  const { runtime, sent } = await setup(t);
  const P = sqlToken.placeholder;
  const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };
  const plan = (operation, key, answer) => operationHandlers.operation_plan(runtime, { goal: { operations: [operation], need: { said: "export the report as me" } }, answers: { [key]: { from: "person", ...answer } } });
  const cases = [
    ["power-bi/207", "g1/body:paginatedReportConfiguration.locale", (text) => ({ said: `locale ${text}`, value: text }), "g1/body:paginatedReportConfiguration.locale"],
    ["power-bi/207", "g1/body:paginatedReportConfiguration.parameterValues", (text) => ({ said: `parameter p is ${text}`, each: [{ name: "p", value: text }] }), "g1/body:paginatedReportConfiguration.parameterValues[].value"],
    ["power-bi/207", "g1/body:paginatedReportConfiguration.identities", (text) => ({ said: `as me, ${text}`, each: [{ username: text, identityBlob: { value: marker } }] }), "g1/body:paginatedReportConfiguration.identities[].username"],
    ["power-bi/127", "g1/body:credentialDetails.credentials", (text) => ({ said: "single sign-on", value: JSON.stringify({ [text]: "" }) }), "g1/body:credentialDetails.credentials"],
  ];
  for (const [operation, key, answer, at] of cases) {
    const refused = await refusal(plan(operation, key, answer(P)));
    assert.equal(refused?.code, "answer_form_invalid", at);
    assert.deepEqual(refused.details.violations, [{ ref: at, code: "sql_token_placeholder" }], at);
    assert.ok(refused.message.includes(sqlToken.placeholder_refused), refused.message);
    assert.equal(JSON.stringify({ message: refused.message, details: refused.details }).includes(P), false, at);
    assert.equal(await refusal(plan(operation, key, answer(operation === "power-bi/127" ? "token" : "user@example.com"))), undefined, at);
  }
  assert.equal(sent.length, 0);
});

test("item 6: a plan that would otherwise run is refused when an ordinary field holds the placeholder text, and a run sends nothing", async (t) => {
  const { received, forward } = await wireServer(t);
  const runtime = await corpusRuntime(t, forward, { credentials: { acquire: async (resource) => resource === "sql" ? SQL : "test-token" } });
  const P = sqlToken.placeholder;
  const person = (said, rest) => ({ from: "person", said, ...rest });
  const goal = { operations: ["power-bi/207"], need: { said: `export Weekly as me, workspace ${workspace}, report ${report}` } };
  const answers = (locale) => ({
    "g1/path_parameters:groupId": person(`workspace ${workspace}`, { id: workspace }),
    "g1/path_parameters:reportId": person(`report ${report}`, { id: report }),
    "g1/body:format": person("as PDF", { value: "PDF" }),
    "g1/body:paginatedReportConfiguration.identities": person("as me, user@example.com", { each: [{ username: "user@example.com", identityBlob: { value: marker } }] }),
    "g1/body:paginatedReportConfiguration.locale": person(`locale ${locale}`, { value: locale }),
  });
  const refusal = async (promise) => { try { const reply = await promise; return reply?.error ?? (reply?.status === "refused" ? reply : undefined); } catch (error) { return error; } };
  const runnable = await operationHandlers.operation_plan(runtime, { goal, answers: answers("en-US") });
  assert.equal(runnable.runnable, true, JSON.stringify(runnable.questions));
  const refused = await refusal(operationHandlers.operation_plan(runtime, { goal, answers: answers(P) }));
  assert.equal(refused?.code, "answer_form_invalid");
  assert.deepEqual(refused.details.violations, [{ ref: "g1/body:paginatedReportConfiguration.locale", code: "sql_token_placeholder" }]);
  assert.equal(JSON.stringify({ message: refused.message, details: refused.details }).includes(P), false);
  const run = await refusal(settledRun(runtime, { goal, answers: answers(P), plan_sha256: runnable.plan_sha256 }, signal));
  assert.equal(run?.code, "answer_form_invalid", JSON.stringify(run));
  assert.equal(JSON.stringify(run).includes(P), false);
  assert.deepEqual(received.filter((entry) => entry.method !== "GET"), []);
});
