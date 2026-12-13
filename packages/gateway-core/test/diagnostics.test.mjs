import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createGateway, GatewayError } from "@spotultra/gateway-core";

import limitsFixture from "./fixtures/limits.json" with { type: "json" };
import definitions from "./fixtures/catalog.json" with { type: "json" };

const cases = JSON.parse(await readFile(new URL("./fixtures/gateway-cases.json", import.meta.url), "utf8"));
const definition = definitions.find((entry) => entry.context.length === 0);
const marker = "[redacted]";

function gateway({ callTool, save = async () => "/saved/diagnostic.json", limits = {} }) {
  const saved = [];
  const upstream = {
    async listTools() { return [structuredClone(cases.tool)]; },
    callTool,
    async close() {},
  };
  const diagnostics = { async save(diagnostic) { saved.push(structuredClone(diagnostic)); return save(diagnostic); } };
  return { gateway: createGateway({ definitions: [definition], limits: { ...limitsFixture, ...limits }, upstream, diagnostics }), saved };
}

async function call(selected) {
  return selected.execute({ server_id: definition.id, tool: cases.tool.name, arguments: structuredClone(cases.valid_arguments) });
}

async function protocolDetails(data, options = {}) {
  const fixture = gateway({ ...options, callTool: async () => { throw new GatewayError("upstream_protocol_error", "Refused.", { protocol_code: -32603, protocol_message: "Upstream message.", protocol_data: data }); } });
  let caught;
  await call(fixture.gateway).catch((error) => { caught = error; });
  assert.ok(caught instanceof GatewayError);
  return { details: caught.details, saved: fixture.saved };
}

const secret = "Zx9QwErTy7UiOpAsDf3GhJkL";

async function redactedData(data, options) {
  return (await protocolDetails(data, options)).details.protocol_data;
}

test("names rule: a member whose name holds a credential word in any casing or separator style has every text and number under it redacted, its structure, booleans and nulls kept", async () => {
  const names = [
    "password", "adminPassword", "sql_password", "DB-PASSWORD", "passwd", "passphrase", "keyPassphrase",
    "secret", "userSecret", "clientSecretValue", "client_secret", "servicePrincipalSecret",
    "credential", "credentials", "storageCredential", "encryptedCredentials",
    "Authorization", "proxy-authorization", "x-ms-authorization-auxiliary", "Cookie", "Set-Cookie", "sessionCookie",
    "accessToken", "personalAccessToken", "refresh_token", "id-token", "SAS_Token", "authToken", "bearerToken", "apiToken", "sessionToken",
    "x-api-key", "APIKey", "accessKey", "accountKey", "privateKey", "signingKey", "Ocp-Apim-Subscription-Key",
    "sharedAccessSignature", "connectionString", "connStr", "assertion", "client_assertion", "passcode",
    "pwd", "sig", "token", "auth", "pin", "otp", "pat", "jwt", "sas", "pfx", "dsn",
  ];
  const cases = [["short", marker], ["", marker], [7, marker], [true, true], [null, null], [{ nested: "value", flag: false }, { nested: marker, flag: false }], [["value", 3], [marker, marker]]];
  for (const [value, expected] of cases) {
    const data = { unfamiliar: { nested: [Object.fromEntries(names.map((name) => [name, value]))] } };
    assert.deepEqual(await redactedData(data), { unfamiliar: { nested: [Object.fromEntries(names.map((name) => [name, expected]))] } }, JSON.stringify(value));
  }
});

test("names rule: an object under a credential name keeps what describes the credential and loses the rest", async () => {
  const data = { credentialDetails: { credentialType: "OAuth2", singleSignOnType: "None", skipTestConnection: false, credentials: { credentialType: "Basic", username: "user", password: "p4ss", values: [{ name: "password", value: "p4ss" }] } } };
  assert.deepEqual(await redactedData(data), { credentialDetails: { credentialType: "OAuth2", singleSignOnType: "None", skipTestConnection: false, credentials: { credentialType: "Basic", username: marker, password: marker, values: [{ name: "password", value: marker }] } } });
});

test("names rule: a name and value pair whose name is a credential name has its value redacted", async () => {
  const data = [{ name: "password", value: secret }, { name: "x-api-key", value: secret }, { key: "Authorization", value: "abc" }, { name: "region", value: "westus" }, { key: "OrderId", value: "SO-1" }];
  assert.deepEqual(await redactedData({ data }), { data: [{ name: "password", value: marker }, { name: "x-api-key", value: marker }, { key: "Authorization", value: marker }, { name: "region", value: "westus" }, { key: "OrderId", value: "SO-1" }] });
});

test("names rule: a member whose name holds token or key, or is code, is redacted when its value has a secret's shape", async () => {
  const names = ["key", "code", "sharedKey", "storageKey", "masterKey", "functionKey", "x-functions-key", "hostKey", "primaryKey", "secondaryKey", "continuationToken", "next_page_token", "csrfToken", "signature", "certificate", "session"];
  const data = Object.fromEntries(names.map((name) => [name, secret]));
  assert.deepEqual(await redactedData(data), Object.fromEntries(names.map((name) => [name, marker])));
  const issued = { key: "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA==", code: "0.AXoAb3Jn-c29tZWNvZGUxMjM0NTY" };
  assert.deepEqual(await redactedData(issued), { key: marker, code: marker });
});

test("names rule: a name that describes a credential, or holds a credential word only by chance, keeps its value", async () => {
  const data = {
    tokenCount: 42, max_tokens: 4096, promptTokens: 12, tokenType: "Bearer", tokenExpiry: "2026-11-27T00:00:00Z",
    keyColumn: "OrderId", keyColumns: ["OrderId", "LineNumber"], primaryKey: "OrderId", secondaryKey: "CustomerNumber", passwordless: true, signatureVersion: "2", sessionCount: 3, primaryKeyColumns: ["OrderId"], partitionKey: "2026-11", sortKey: "CustomerNumber", keyVaultSecretReference: { connectionId: "00000000-0000-0000-0000-000000000000", secretName: "conn-secret", secretVersion: "1" },
    credentialType: "OAuth2", credentialID: "abc", credential_material_withheld: ["response:credentials"], secret_inputs: ["body:credentialDetails.credentials.password"], passwordPolicy: "Complex", passwordRequired: true, authorizationUrl: "https://login.example/authorize",
    cookieName: "session", key: "body:connectionDetails.parameters[0].value", code: "HTTP_500", errorCode: "Workload_FailedToParseFile", "error-code": "HTTP_500", "status-code": "InternalServerError",
    requestId: "00000000-0000-0000-0000-000000000000", monkey: "banana", keyboard: "en-US", continuationToken: "abc", hockeyTeam: "x",
  };
  assert.deepEqual(await redactedData(data), data);
});

const headerTexts = [
  ["Authorization: Basic dXNlcjpwYXNzd29yZA==", "Authorization: Basic [redacted]"],
  ["Authorization: Basic dXNlcjpwYXNz", "Authorization: Basic [redacted]"],
  ["authorization: basic abcdefgh", "authorization: basic [redacted]"],
  [`Authorization: Bearer ${secret}`, "Authorization: Bearer [redacted]"],
  [`Proxy-Authorization: Digest ${secret}`, "Proxy-Authorization: Digest [redacted]"],
  ["Authorization: SharedAccessSignature sr=https%3A%2F%2Fx&sig=abc&se=1", "Authorization: SharedAccessSignature [redacted]"],
  [`authorization: ${secret}`, "authorization: [redacted]"],
  [`Authorization=${secret}`, "Authorization=[redacted]"],
  [`"authorization": "${secret}"`, "\"authorization\": \"[redacted]\""],
  [`Cookie: session=${secret}; other=1`, "Cookie: [redacted]"],
  [`set-cookie: id=${secret}; Path=/; HttpOnly`, "set-cookie: [redacted]"],
];

test("headers rule: every Authorization, Proxy-Authorization, Cookie and Set-Cookie value in text is redacted, with or without a scheme", async () => {
  assert.deepEqual((await redactedData({ texts: headerTexts.map(([text]) => text) })).texts, headerTexts.map(([, expected]) => expected));
});

const presentedTexts = [
  ["Basic dXNlcjpwYXNz in a log line", "Basic [redacted] in a log line"],
  ["sent Basic YWxhZGRpbjpvcGVuc2VzYW1l to the gateway", "sent Basic [redacted] to the gateway"],
  [`connect with Bearer ${secret} now`, "connect with Bearer [redacted] now"],
  ["bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl", "bearer [redacted]"],
  ["retry with Bearer fixture-credential-value-text", "retry with Bearer [redacted]"],
];

test("presented rule: a Basic or Bearer value anywhere in text is redacted", async () => {
  assert.deepEqual((await redactedData({ texts: presentedTexts.map(([text]) => text) })).texts, presentedTexts.map(([, expected]) => expected));
});

const texts = [
  ["token eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl in a sentence", "token [redacted] in a sentence"],
  ["sastoken=abc123 sas_token=def456", "sastoken=[redacted]"],
  ["x-api-key: abc123; api-key: def456; subscription-key=ghi789", "x-api-key: [redacted]; api-key: [redacted]; subscription-key=[redacted]"],
  ["pwd='x y'", "pwd='[redacted]'"],
  ["Password=p@ss w0rd", "Password=[redacted]"],
  ["password=\"two words\"", "password=\"[redacted]\""],
  ["adminPassword=hunter2", "adminPassword=[redacted]"],
  ["sql_password: p4ss", "sql_password: [redacted]"],
  ["DB_SECRET=letmein", "DB_SECRET=[redacted]"],
  [`x-functions-key: ${secret}`, "x-functions-key: [redacted]"],
  [`?code=${secret}&key=${secret}&state=ok`, "?code=[redacted]&key=[redacted]&state=ok"],
  [`https://user:${secret}@host.example/path`, "https://user:[redacted]@host.example/path"],
  [`run --password ${secret} now`, "run --password [redacted] now"],
  [`the password is ${secret}`, "the password is [redacted]"],
  [`grant_type=x&client_secret%3D${secret}&scope=y`, "grant_type=x&client_secret%3D[redacted]&scope=y"],
  [`used bearer:${secret}`, "used bearer:[redacted]"],
  ["Server=tcp:host;Password=p@ss w0rd;Encrypt=True", "Server=tcp:host;Password=[redacted];Encrypt=True"],
  ["https://account.blob.core.windows.net/c?sv=2020&sig=AbC%2Fd123&se=2026", "https://account.blob.core.windows.net/c?sv=2020&sig=[redacted]&se=2026"],
  ["{\"requestId\":\"00000000-0000-0000-0000-000000000000\",\"password\":\"ab", "{\"requestId\":\"00000000-0000-0000-0000-000000000000\",\"password\":\"[redacted]"],
  [JSON.stringify({ requestId: "00000000-0000-0000-0000-000000000000", detail: { clientSecret: "s3cr3t" } }), JSON.stringify({ requestId: "00000000-0000-0000-0000-000000000000", detail: { clientSecret: marker } })],
];

test("text rule: a value after a credential name in text is redacted, a quoted one to its closing quote and a cut one to its end", async () => {
  assert.deepEqual((await redactedData({ texts: texts.map(([text]) => text) })).texts, texts.map(([, expected]) => expected));
});

test("ordinary diagnostic text keeps its reason", async () => {
  const ordinary = [
    "Invalid token: expired",
    "The secret: was not found in the vault",
    "password: required",
    "password: required.",
    "Authorization: denied for this user",
    "Authorization: required",
    "Cookie: missing",
    "Basic authentication failed for the data source",
    "Bearer token is missing",
    "The access token has expired. Sign in again.",
    "error code: InvalidInput",
    "primary key violation on key=OrderId",
    "the tokenCount=5 exceeded the limit",
    "keyColumn=OrderId is not unique",
    "credentialType=OAuth2 is not supported",
    "WWW-Authenticate: Bearer realm=\"api\", error=\"insufficient_scope\"",
    "Power BI is having trouble right now. Please try again in a moment. RootActivityId: 00000000-0000-0000-0000-000000000000.",
    "The UseCallerIdentity field is required.",
    "The request has an invalid input",
    "token: 401 Unauthorized",
    "password=required",
    "sig=missing",
    "secret=null",
    "password is required",
    "the password is not set",
    "https://host.example/path?query=1",
    "--verbose -p",
  ];
  assert.deepEqual((await redactedData({ ordinary })).ordinary, ordinary);
});

test("a tool-returned error is redacted inside the JSON its text carries", async () => {
  const body = JSON.stringify({ error: { code: "api_error_response", details: { error_text: JSON.stringify({ errorCode: "InvalidInput", password: "s3cr3t", message: "The request has an invalid input" }) } } });
  const fixture = gateway({ callTool: async () => ({ isError: true, content: [{ type: "text", text: body }] }) });
  const reply = await call(fixture.gateway);
  assert.equal(reply.isError, true);
  assert.equal(reply.content.length, 1);
  const details = JSON.parse(reply.content[0].text).error.details;
  assert.deepEqual(JSON.parse(details.error_text), { errorCode: "InvalidInput", password: marker, message: "The request has an invalid input" });
});

test("a small tool-returned error is its upstream content alone, with no envelope", async () => {
  const content = [{ type: "text", text: JSON.stringify({ error: { code: "not_found", message: "The workspace was not found." } }) }];
  const fixture = gateway({ callTool: async () => ({ isError: true, content }) });
  assert.deepEqual(await call(fixture.gateway), { isError: true, content });
  assert.equal(fixture.saved.length, 0);
});

test("an oversized tool-returned error keeps the start of each text block, then names the saved file holding the redacted whole", async () => {
  const limits = { diagnostic_inline_bytes: 4096, summary_chars: 64 };
  const body = `${"x".repeat(8192)} password=s3cr3t`;
  const fixture = gateway({ limits, callTool: async () => ({ isError: true, content: [{ type: "text", text: body }, { type: "image", data: "A".repeat(8192), mimeType: "image/png" }] }) });
  const reply = await call(fixture.gateway);
  assert.equal(reply.isError, true);
  assert.equal(reply.content.length, 2);
  assert.equal(reply.content[0].text, "x".repeat(limits.summary_chars));
  const notice = JSON.parse(reply.content[1].text);
  assert.equal(notice.diagnostic_truncated, true);
  assert.equal(notice.diagnostic_file, "/saved/diagnostic.json");
  assert.equal(typeof notice.next_step, "string");
  assert.equal(fixture.saved.length, 1);
  assert.equal(JSON.stringify(fixture.saved).includes("s3cr3t"), false);
  assert.equal(fixture.saved[0].content[0].text, `${"x".repeat(8192)} password=${marker}`);
  assert.equal(fixture.saved[0].server_id, definition.id);
  assert.equal(fixture.saved[0].tool, cases.tool.name);
  assert.equal(fixture.saved[0].isError, true);
});

test("an oversized tool-returned error of many short text blocks is cut to summary_chars in all", async () => {
  const limits = { diagnostic_inline_bytes: 4096, summary_chars: 100 };
  const blocks = Array.from({ length: 200 }, (_, index) => ({ type: "text", text: `failure ${String(index).padStart(3, "0")} ${"z".repeat(28)}` }));
  const fixture = gateway({ limits, callTool: async () => ({ isError: true, content: blocks }) });
  const reply = await call(fixture.gateway);
  const excerpt = reply.content.slice(0, -1);
  assert.equal(excerpt.map((block) => block.text).join(""), blocks.map((block) => block.text).join("").slice(0, limits.summary_chars));
  assert.equal(excerpt.length, Math.ceil(limits.summary_chars / blocks[0].text.length));
  assert.equal(JSON.parse(reply.content.at(-1).text).diagnostic_truncated, true);
  assert.equal(fixture.saved[0].content.length, blocks.length);
});

test("an oversized tool-returned error that cannot be saved says so after its excerpt", async () => {
  const fixture = gateway({ limits: { diagnostic_inline_bytes: 4096 }, save: async () => { throw new Error("disk full"); }, callTool: async () => ({ isError: true, content: [{ type: "text", text: "y".repeat(8192) }] }) });
  const reply = await call(fixture.gateway);
  const notice = JSON.parse(reply.content.at(-1).text);
  assert.equal(notice.diagnostic_truncated, true);
  assert.equal(notice.diagnostic_file, undefined);
  assert.match(notice.next_step, /could not be saved/u);
});

test("an oversized diagnostic is saved only after redaction", async () => {
  const { details, saved } = await protocolDetails({ large: "x".repeat(8192), note: "retry with password=s3cr3t" }, { limits: { diagnostic_inline_bytes: 4096 } });
  assert.equal(details.diagnostic_truncated, true);
  assert.equal(details.diagnostic_file, "/saved/diagnostic.json");
  assert.equal(saved.length, 1);
  assert.equal(JSON.stringify(saved).includes("s3cr3t"), false);
  assert.equal(saved[0].details.protocol_data.note, "retry with password=[redacted]");
});

test("an oversized diagnostic that cannot be saved says so", async () => {
  const { details } = await protocolDetails({ large: "x".repeat(8192) }, { limits: { diagnostic_inline_bytes: 4096 }, save: async () => { throw new Error("disk full"); } });
  assert.equal(details.diagnostic_truncated, true);
  assert.equal(details.diagnostic_file, undefined);
  assert.equal(typeof details.next_step, "string");
  assert.match(details.next_step, /could not be saved/u);
});
