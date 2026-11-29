import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer, fromJsonSchema } from "@modelcontextprotocol/server";
import { hostPrivateServer } from "../dist/hosting/private-http.js";
import { GatewayError } from "@spotultra/gateway-core";

const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const settings = runtime.authored_host;
const wire = { admitted_hosts: runtime.endpoint_policy.private_hosts, endpoint: runtime.authored_composition.endpoint, authorization_header: runtime.upstream_transport.authorization_header, authorization_prefix: runtime.upstream_transport.authorization_prefix };
const refusals = JSON.parse(await readFile(new URL("../config/hosting/errors.json", import.meta.url), "utf8")).refusals;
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

async function hosted(t, options = {}) {
  const host = await hostPrivateServer({
    credential,
    settings,
    wire,
    ...options,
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
    assert.deepEqual(JSON.parse(response.body), { error: refusals.denied });
  }
});

test("private hosting accepts a real SDK connection with its own credential and returns a complete multi-megabyte echo", async (t) => {
  const host = await hosted(t);
  const client = new Client({ name: "private-host-client", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(host.endpoint), { requestInit: { headers: { Authorization: `Bearer ${credential}` } }, onInsufficientScope: "throw" }));
  const listed = await client.listTools();
  const result = await client.callTool({ name: "echo", arguments: { value: "isolated" } }, { toolDefinition: listed.tools[0] });
  assert.equal(result.content[0].text, "isolated");
  assert.equal(Object.hasOwn(settings, "request_max_bytes"), false);
  const large = "x".repeat(2 * 1048576);
  const echoed = await client.callTool({ name: "echo", arguments: { value: large } }, { toolDefinition: listed.tools[0] });
  assert.equal(echoed.content[0].text, large);
});

const call = (value) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "echo", arguments: { value } } });
const accept = { Authorization: `Bearer ${credential}`, accept: "application/json, text/event-stream" };

test("the private host delivers the first reply chunk before completion and cancels the producer on disconnect", async (t) => {
  const cancelled = Promise.withResolvers();
  let calls = 0;
  const host = await hosted(t, { async call() {
    calls += 1;
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from("first")); },
      cancel() { cancelled.resolve(); },
    }));
  } });
  const abort = new AbortController();
  t.after(() => abort.abort());
  const response = await fetch(host.endpoint, { method: "POST", headers: accept, body: call("read"), signal: abort.signal });
  const reader = response.body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), "first");
  abort.abort();
  await cancelled.promise;
  assert.equal(calls, 1);
});

test("a host's readiness check runs before each request is served, and its failure is refused with the failure's code and message", async (t) => {
  let ready = 0;
  const host = await hosted(t, { async ready() { ready += 1; if (ready > 1) throw new GatewayError("corpus_root_missing", "The corpus is gone."); } });
  const first = await rawRequest(host.endpoint, accept, call("served"));
  assert.equal(first.status, 200, first.body);
  const second = await rawRequest(host.endpoint, accept, call("refused"));
  assert.equal(second.status, 503);
  assert.deepEqual(JSON.parse(second.body), { error: { code: "corpus_root_missing", message: "The corpus is gone." } });
  const denied = await rawRequest(host.endpoint, {}, call("never"));
  assert.equal(denied.status, 403);
  assert.equal(ready, 2);
});
