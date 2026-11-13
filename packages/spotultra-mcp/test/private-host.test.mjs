import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer, fromJsonSchema } from "@modelcontextprotocol/server";
import { hostPrivateServer } from "../dist/hosting/private-http.js";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8")).authored_host;
const credential = "a".repeat(64);

function rawRequest(url, headers, body = "{}") {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { method: "POST", headers: { "content-type": "application/json", ...headers } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.once("error", reject);
    request.end(body);
  });
}

async function hosted(t) {
  const host = await hostPrivateServer({
    credential,
    settings,
    createServer() {
      const server = new McpServer({ name: "private-host-fixture", version: "0.0.0" });
      server.registerTool("echo", { inputSchema: fromJsonSchema({ type: "object", additionalProperties: false, required: ["value"], properties: { value: { type: "string" } } }) }, ({ value }) => ({ content: [{ type: "text", text: value }] }));
      return server;
    },
  });
  t.after(() => host.close());
  return host;
}

test("private hosting refuses absent or wrong credentials, origins, wrong paths and Host substitutions", async (t) => {
  const host = await hosted(t);
  for (const [path, headers] of [
    [host.endpoint, {}],
    [host.endpoint, { Authorization: "Bearer wrong" }],
    [host.endpoint, { Authorization: `Bearer ${credential}`, Origin: "https://example.invalid" }],
    [`${host.endpoint}?unexpected=1`, { Authorization: `Bearer ${credential}` }],
    [host.endpoint, { Authorization: `Bearer ${credential}`, Host: "example.invalid" }],
  ]) {
    const response = await rawRequest(path, headers);
    assert.equal(response.status, 403);
    assert.deepEqual(JSON.parse(response.body), { error: "private_access_denied" });
  }
});

test("private hosting accepts a real SDK connection with its own credential and enforces body bounds", async (t) => {
  const host = await hosted(t);
  const client = new Client({ name: "private-host-client", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(host.endpoint), { requestInit: { headers: { Authorization: `Bearer ${credential}` } }, onInsufficientScope: "throw" }));
  const listed = await client.listTools();
  const result = await client.callTool({ name: "echo", arguments: { value: "isolated" } }, { toolDefinition: listed.tools[0] });
  assert.equal(result.content[0].text, "isolated");
  const oversized = await rawRequest(host.endpoint, { Authorization: `Bearer ${credential}`, "content-length": String(settings.request_max_bytes + 1) }, "");
  assert.equal(oversized.status, 413);
});
