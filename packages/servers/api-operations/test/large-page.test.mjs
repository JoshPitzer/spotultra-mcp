import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createApiOperationsServer } from "../dist/src/index.js";
import { corpusRuntime } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

const count = 18000;
const description = "x".repeat(4096);
const select = ["response:value[].displayName"];

async function connect(t, api) {
  const server = createApiOperationsServer(api);
  const client = new Client({ name: "large-response-test", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [request, reply] = InMemoryTransport.createLinkedPair();
  await server.connect(reply);
  await client.connect(request);
  return async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
}

function servicePage(from, size, malformed) {
  function* chunks() {
    yield '{"value":[';
    for (let i = from; i < from + size; ++i) {
      if (i !== from) yield ",";
      yield JSON.stringify({ id: guid(i + 1), displayName: "Workspace " + (i + 1), description });
    }
    const next = from + size;
    yield next < count ? '],"continuationToken":"' + next + '"}' : malformed ? '],}' : ']}';
  }
  return new Response(Readable.toWeb(Readable.from(chunks(), { objectMode: false })), { headers: { "content-type": "application/json" } });
}

test("a single large JSON page supplies the same inventory, saved selections and preview as smaller pages", async (t) => {
  let size;
  let requests;
  let malformed = false;
  const api = await corpusRuntime(t, (url) => {
    const from = Number(new URL(String(url)).searchParams.get("continuationToken") ?? 0);
    assert.equal(from, requests++ * size);
    return servicePage(from, size, malformed);
  });
  const call = await connect(t, api);
  const id = "fabric/106";
  const form = await call("operation_form", { id });
  const args = { id, input: {}, operation_sha256: form.operation_sha256, select, max_items: 1 };
  for (size of [count / 2, count]) {
    requests = 0;
    const result = await call("operation_call", args);
    assert.equal(result.result_complete, true, result.code);
    assert.equal(result.pages_fetched, count / size);
    assert.ok(result.download.bytes > 64 * 1024 * 1024);
    assert.deepEqual(result.items, { total: count, returned: 1 });
    assert.equal(result.response.data.value[0].displayName, "Workspace 1");
    const last = await call("operation_result", { result: result.result, select, offset: count - 1 });
    assert.equal(last.response.data.value[0].displayName, "Workspace 18000");
    const filtered = await call("operation_result", { result: result.result, select, where: [{ path: select[0], equals: "Workspace 18000" }] });
    assert.equal(filtered.items.matched, 1);
    assert.equal(requests, count / size);
  }
  size = count;
  requests = 0;
  malformed = true;
  const bad = await call("operation_call", args);
  assert.equal(bad.code, "api_response_invalid");
  assert.equal(bad.body_unreadable, true);
  assert.equal(bad.result, undefined);
  assert.ok(bad.download.bytes > 64 * 1024 * 1024);
});

test("buffered service refusals past 64 MiB keep their status and service code with or without Content-Length", async (t) => {
  let declared = false;
  const block = Buffer.alloc(1024 * 1024, 120);
  const start = '{"padding":"';
  const end = '","errorCode":"FixtureRefused","message":"Service refused the request"}';
  const api = await corpusRuntime(t, () => {
    function* chunks() {
      yield start;
      for (let index = 0; index < 65; index++) yield block;
      yield end;
    }
    const headers = { "content-type": "application/json" };
    if (declared) headers["content-length"] = String(start.length + 65 * block.length + end.length);
    return new Response(Readable.toWeb(Readable.from(chunks(), { objectMode: false })), { status: 403, headers });
  });
  const call = await connect(t, api);
  const id = "fabric/106";
  const form = await call("operation_form", { id });
  for (declared of [false, true]) {
    const result = await call("operation_call", { id, input: {}, operation_sha256: form.operation_sha256 });
    assert.equal(result.code, "api_error_response");
    assert.equal(result.http_status, 403);
    assert.equal(result.error_code, "FixtureRefused");
  }
});
