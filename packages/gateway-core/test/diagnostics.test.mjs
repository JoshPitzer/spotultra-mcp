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

test("credential members are redacted by name at any depth of an unfamiliar field", async () => {
  const names = ["x-api-key", "accessKey", "primaryKey", "passphrase", "Ocp-Apim-Subscription-Key", "assertion", "client_assertion", "password", "Authorization", "accessToken", "SAS_Token", "connectionString", "sig"];
  const data = { unfamiliar: { nested: [Object.fromEntries(names.map((name) => [name, `value-of-${name}`]))] } };
  const { details } = await protocolDetails(data);
  assert.deepEqual(details.protocol_data, { unfamiliar: { nested: [Object.fromEntries(names.map((name) => [name, marker]))] } });
});

test("key and code are redacted only when their value has a secret's shape, so error codes and violation keys survive", async () => {
  const data = {
    issued: { key: "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA==", code: "0.AXoAb3Jn-c29tZWNvZGUxMjM0NTY" },
    ordinary: { key: "body:credentialDetails.credentials.useCallerIdentity", code: "unknown_member", errorCode: "Workload_FailedToParseFile", status: { code: "HTTP_500" } },
    identifier: { key: "00000000-0000-0000-0000-000000000000" },
  };
  const { details } = await protocolDetails(data);
  assert.deepEqual(details.protocol_data, { ...data, issued: { key: marker, code: marker } });
});

const texts = [
  ["Authorization: Basic dXNlcjpwYXNzd29yZA==", "Authorization: Basic [redacted]"],
  ["Authorization: Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl", "Authorization: Bearer [redacted]"],
  ["token eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl in a sentence", "token [redacted] in a sentence"],
  ["sastoken=abc123 sas_token=def456", "sastoken=[redacted]"],
  ["x-api-key: abc123; api-key: def456; subscription-key=ghi789", "x-api-key: [redacted]; api-key: [redacted]; subscription-key=[redacted]"],
  ["pwd='x y'", "pwd='[redacted]'"],
  ["Password=p@ss w0rd", "Password=[redacted]"],
  ["password=\"two words\"", "password=\"[redacted]\""],
  ["Server=tcp:host;Password=p@ss w0rd;Encrypt=True", "Server=tcp:host;Password=[redacted];Encrypt=True"],
  ["https://account.blob.core.windows.net/c?sv=2020&sig=AbC%2Fd123&se=2026", "https://account.blob.core.windows.net/c?sv=2020&sig=[redacted]&se=2026"],
  ["{\"requestId\":\"00000000-0000-0000-0000-000000000000\",\"password\":\"ab", "{\"requestId\":\"00000000-0000-0000-0000-000000000000\",\"password\":\"[redacted]"],
  [JSON.stringify({ requestId: "00000000-0000-0000-0000-000000000000", detail: { clientSecret: "s3cr3t" } }), JSON.stringify({ requestId: "00000000-0000-0000-0000-000000000000", detail: { clientSecret: marker } })],
];

test("credentials inside free text are redacted by shape, quoted values up to their closing quote, cut text to its end", async () => {
  const { details } = await protocolDetails({ texts: texts.map(([text]) => text) });
  assert.deepEqual(details.protocol_data.texts, texts.map(([, expected]) => expected));
});

test("ordinary diagnostic text keeps its reason", async () => {
  const ordinary = [
    "Invalid token: expired",
    "The secret: was not found in the vault",
    "password: required",
    "Basic authentication failed for the data source",
    "Bearer token is missing",
    "Power BI is having trouble right now. Please try again in a moment. RootActivityId: 00000000-0000-0000-0000-000000000000.",
    "The UseCallerIdentity field is required.",
  ];
  const { details } = await protocolDetails({ ordinary });
  assert.deepEqual(details.protocol_data.ordinary, ordinary);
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
