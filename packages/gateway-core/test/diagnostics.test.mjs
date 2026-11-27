import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createGateway, GatewayError } from "@spotultra/gateway-core";

const runtime = JSON.parse(await readFile(new URL("../../spotultra-mcp/config/runtime.json", import.meta.url), "utf8"));
const catalog = JSON.parse(await readFile(new URL("../../spotultra-mcp/data/microsoft-upstreams.json", import.meta.url), "utf8"));
const cases = JSON.parse(await readFile(new URL("./fixtures/gateway-cases.json", import.meta.url), "utf8"));
const definition = catalog.upstreams.find((entry) => entry.context.length === 0);
const marker = "[redacted]";

function gateway({ callTool, save = async () => "/saved/diagnostic.json", limits = {} }) {
  const saved = [];
  const upstream = {
    async listTools() { return [structuredClone(cases.tool)]; },
    callTool,
    async close() {},
  };
  const diagnostics = { async save(diagnostic) { saved.push(structuredClone(diagnostic)); return save(diagnostic); } };
  return { gateway: createGateway({ definitions: [definition], limits: { ...runtime.gateway_limits, ...limits }, upstream, diagnostics }), saved };
}

async function call(selected) {
  const description = await selected.execute({ mode: "describe", server_id: definition.id, tool: cases.tool.name });
  return selected.execute({ mode: "call", server_id: definition.id, tool: cases.tool.name, schema_sha256: description.schema_sha256, arguments: structuredClone(cases.valid_arguments) });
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

test("names rule: a member whose name holds a credential word in any casing or separator style is redacted whatever its value", async () => {
  const names = [
    "password", "adminPassword", "sql_password", "DB-PASSWORD", "passwd", "passphrase", "keyPassphrase",
    "secret", "userSecret", "clientSecretValue", "client_secret", "servicePrincipalSecret",
    "credential", "credentials", "storageCredential", "encryptedCredentials",
    "Authorization", "proxy-authorization", "x-ms-authorization-auxiliary", "Cookie", "Set-Cookie", "sessionCookie",
    "accessToken", "personalAccessToken", "refresh_token", "id-token", "SAS_Token", "authToken", "bearerToken", "apiToken", "sessionToken",
    "x-api-key", "APIKey", "accessKey", "accountKey", "primaryKey", "secondaryKey", "privateKey", "signingKey", "Ocp-Apim-Subscription-Key",
    "sharedAccessSignature", "connectionString", "assertion", "client_assertion",
    "pwd", "sig", "token", "auth",
  ];
  const values = ["short", "", 7, true, null, { nested: "value" }, ["value"]];
  for (const value of values) {
    const data = { unfamiliar: { nested: [Object.fromEntries(names.map((name) => [name, value]))] } };
    assert.deepEqual(await redactedData(data), { unfamiliar: { nested: [Object.fromEntries(names.map((name) => [name, marker]))] } }, JSON.stringify(value));
  }
});

test("names rule: a member whose name holds token or key, or is code, is redacted when its value has a secret's shape", async () => {
  const names = ["key", "code", "sharedKey", "storageKey", "masterKey", "functionKey", "x-functions-key", "hostKey", "continuationToken", "next_page_token", "csrfToken"];
  const data = Object.fromEntries(names.map((name) => [name, secret]));
  assert.deepEqual(await redactedData(data), Object.fromEntries(names.map((name) => [name, marker])));
  const issued = { key: "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA==", code: "0.AXoAb3Jn-c29tZWNvZGUxMjM0NTY" };
  assert.deepEqual(await redactedData(issued), { key: marker, code: marker });
});

test("names rule: a name that describes a credential, or holds a credential word only by chance, keeps its value", async () => {
  const data = {
    tokenCount: 42, max_tokens: 4096, promptTokens: 12, tokenType: "Bearer", tokenExpiry: "2026-11-27T00:00:00Z",
    keyColumn: "OrderId", keyColumns: ["OrderId", "LineNumber"], primaryKeyColumns: ["OrderId"], partitionKey: "2026-11", sortKey: "CustomerNumber", keyVaultSecretReference: { connectionId: "00000000-0000-0000-0000-000000000000", secretName: "conn-secret", secretVersion: "1" },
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
  ];
  assert.deepEqual((await redactedData({ ordinary })).ordinary, ordinary);
});

test("a tool-returned error is redacted inside the JSON its text carries", async () => {
  const body = JSON.stringify({ error: { code: "api_error_response", details: { error_text: JSON.stringify({ errorCode: "InvalidInput", password: "s3cr3t", message: "The request has an invalid input" }) } } });
  const fixture = gateway({ callTool: async () => ({ isError: true, content: [{ type: "text", text: body }] }) });
  const reply = await call(fixture.gateway);
  const details = JSON.parse(reply.result.content[0].text).error.details;
  assert.deepEqual(JSON.parse(details.error_text), { errorCode: "InvalidInput", password: marker, message: "The request has an invalid input" });
});

test("an oversized diagnostic is saved only after redaction", async () => {
  const { details, saved } = await protocolDetails({ large: "x".repeat(8192), note: "retry with password=s3cr3t" }, { limits: { output_max_bytes: 4096 } });
  assert.equal(details.diagnostic_truncated, true);
  assert.equal(details.diagnostic_file, "/saved/diagnostic.json");
  assert.equal(saved.length, 1);
  assert.equal(JSON.stringify(saved).includes("s3cr3t"), false);
  assert.equal(saved[0].details.protocol_data.note, "retry with password=[redacted]");
});

test("an oversized diagnostic that cannot be saved says so", async () => {
  const { details } = await protocolDetails({ large: "x".repeat(8192) }, { limits: { output_max_bytes: 4096 }, save: async () => { throw new Error("disk full"); } });
  assert.equal(details.diagnostic_truncated, true);
  assert.equal(details.diagnostic_file, undefined);
  assert.equal(typeof details.next_step, "string");
  assert.match(details.next_step, /could not be saved/u);
});
