import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { mock, test } from "node:test";

const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const errors = JSON.parse(await readFile(new URL("../config/hosting/errors.json", import.meta.url), "utf8"));
const wire = { admitted_hosts: runtime.endpoint_policy.private_hosts, endpoint: runtime.authored_composition.endpoint, authorization_header: runtime.upstream_transport.authorization_header, authorization_prefix: runtime.upstream_transport.authorization_prefix };
let fetchRequest;
let closeHandler;
let listener;
const { createServer } = await import("node:http");
mock.module("node:http", { namedExports: { createServer(...args) { listener = createServer(...args); return listener; } } });
mock.module("@modelcontextprotocol/server", { namedExports: { createMcpHandler() { return { fetch: (...args) => fetchRequest(...args), close: () => closeHandler() }; } } });
const { hostPrivateServer } = await import("../dist/hosting/private-http.js");

function request(endpoint, { headers = {}, method = "POST", body = "{}" } = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(endpoint, { method, headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString() }));
    });
    outgoing.once("error", reject);
    outgoing.end(body);
  });
}

async function host(t, options = {}) {
  fetchRequest = async () => new Response(null, { status: 204 });
  closeHandler = async () => {};
  const result = await hostPrivateServer({ createServer: () => {}, credential: "secret", settings: runtime.authored_host, wire, ...options });
  t.after(() => result.close().catch(() => {}));
  return result;
}

const authorization = { authorization: "Bearer secret" };

test("admission precedes method and readiness; readiness precedes body parsing and duplicate call rejection", async (t) => {
  let ready = 0;
  let calls = 0;
  const result = await host(t, { async ready() { ready += 1; }, async call(_id, run) { calls += 1; return run(); } });
  assert.equal((await request(result.endpoint, { method: "GET" })).status, 403);
  const wrongMethod = await request(result.endpoint, { method: "GET", headers: authorization });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.allow, "POST");
  assert.equal(ready, 0);
  for (const options of [
    { headers: authorization, body: "{" },
    { headers: { ...authorization, "spotultra-call": ["one", "two"] } },
  ]) {
    const response = await request(result.endpoint, options);
    assert.equal(response.status, 400);
    assert.deepEqual(JSON.parse(response.body), { error: errors.refusals.refused });
  }
  assert.equal(ready, 2);
  assert.equal(calls, 0);
});

test("admission rejects duplicate headers and compares credentials exactly with unchanged rejection headers", async (t) => {
  let ready = 0;
  const result = await host(t, { async ready() { ready += 1; } });
  const hostname = new URL(result.endpoint).host;
  for (const headers of [
    ["Host", hostname, "hOsT", hostname, "Authorization", authorization.authorization],
    { Authorization: [authorization.authorization, authorization.authorization] },
    { authorization: "bearer secret" },
    { authorization: "Bearer secreu" },
    { authorization: "Bearer sécret" },
  ]) {
    const response = await request(result.endpoint, { method: "GET", headers });
    assert.equal(response.status, 403);
    assert.deepEqual(JSON.parse(response.body), { error: errors.refusals.denied });
    assert.equal(response.headers.allow, undefined);
    assert.equal(response.headers["content-type"], "application/json");
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers.connection, "close");
  }
  assert.equal(ready, 0);
});

test("dispatch receives the parsed body and sanitized headers; request listeners are cleaned up", async (t) => {
  let incoming;
  let outgoing;
  let dispatched;
  const result = await host(t, { async call(id, run) { assert.equal(id, "call-id"); return run(); } });
  listener.on("request", (req, res) => { incoming = req; outgoing = res; });
  fetchRequest = async (webRequest, options) => { dispatched = { webRequest, options }; return new Response(null, { status: 204, headers: { "cache-control": "public", "x-fixture": "kept" } }); };
  const response = await request(result.endpoint, { headers: { ...authorization, cookie: "private", "spotultra-call": "call-id", "x-input": "kept" }, body: '{"value":1}' });
  assert.equal(response.status, 204);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["x-fixture"], "kept");
  assert.deepEqual(dispatched.options, { parsedBody: { value: 1 } });
  assert.equal(await dispatched.webRequest.text(), '{"value":1}');
  for (const name of ["authorization", "cookie", "spotultra-call"]) assert.equal(dispatched.webRequest.headers.has(name), false);
  assert.equal(dispatched.webRequest.headers.get("x-input"), "kept");
  assert.equal(outgoing.listeners("close").some((fn) => fn.name === "disconnected"), false);
  assert.equal(incoming.complete, true);
  const first = result.close();
  assert.equal(result.close(), first);
  await first;
  assert.equal(dispatched.webRequest.signal.aborted, true);
  assert.equal(listener.listening, false);
});

test("shutdown retains its timeout and closes the listener when the MCP handler does not settle", async (t) => {
  const result = await host(t, { settings: { ...runtime.authored_host, shutdown_timeout_ms: 10 } });
  closeHandler = () => new Promise(() => {});
  await assert.rejects(result.close(), { code: errors.shutdown_timeout.code, message: errors.shutdown_timeout.message });
  assert.equal(listener.listening, false);
});

test("requests read current input properties lazily and invoke callbacks on the original input", async (t) => {
  const reads = [];
  let credential = "initial";
  let ready;
  let call;
  fetchRequest = async () => new Response(null, { status: 204 });
  closeHandler = async () => {};
  const input = {
    createServer: () => {}, settings: runtime.authored_host, wire,
    get credential() { reads.push("credential"); return credential; },
    get ready() { reads.push("ready"); return ready; },
    get call() { reads.push("call"); return call; },
  };
  const result = await hostPrivateServer(input);
  t.after(() => result.close());
  assert.deepEqual(reads, []);
  credential = "changed";
  ready = async function () { assert.equal(this, input); reads.push("ready invoked"); };
  call = async function (id, run) { assert.equal(this, input); assert.equal(id, "updated"); reads.push("call invoked"); return run(); };
  assert.equal((await request(result.endpoint, { headers: { host: "wrong.invalid" } })).status, 403);
  assert.deepEqual(reads, []);
  assert.equal((await request(result.endpoint, { headers: { authorization: "Bearer initial" } })).status, 403);
  assert.deepEqual(reads, ["credential"]);
  reads.length = 0;
  assert.equal((await request(result.endpoint, { headers: { authorization: "Bearer changed", "spotultra-call": "updated" } })).status, 204);
  assert.deepEqual(reads, ["credential", "ready", "ready", "ready invoked", "call", "call", "call invoked"]);
});
