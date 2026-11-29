import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createApiOperationsServer } from "../dist/src/index.js";
import { context, corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

async function connect(t, runtime) {
  const server = createApiOperationsServer(runtime);
  const client = new Client({ name: "saved-result-test", version: "0.0.0" });
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [requests, replies] = InMemoryTransport.createLinkedPair();
  await server.connect(replies);
  await client.connect(requests);
  async function call(name, args) {
    const reply = await client.callTool({ name, arguments: args });
    return reply.structuredContent ?? JSON.parse(reply.content[0].text);
  }
  async function operation(id) {
    return { id, operation_sha256: (await call("operation_form", { id })).operation_sha256 };
  }
  return { call, operation };
}

test("a reviewed definition can be read and copied a day later after the source changes", async (t) => {
  const start = Date.now();
  let elapsed = 0;
  t.mock.method(Date, "now", () => start + elapsed);
  const reviewed = { format: "PBIR-Legacy", parts: [{ path: "report.json", payload: Buffer.from("reviewed").toString("base64"), payloadType: "InlineBase64" }] };
  let source = reviewed;
  let reads = 0;
  const sentDefinitions = [];
  const runtime = await corpusRuntime(t, async (address, init) => {
    if (new URL(address).pathname.endsWith("/getDefinition")) {
      reads++;
      return json({ definition: source });
    }
    assert.equal(new URL(address).pathname, "/v1/workspaces/" + guid(2) + "/items");
    sentDefinitions.push(JSON.parse(await new Response(init.body).text()).definition);
    return json({ id: guid(4), displayName: "Sales copy", type: "Report", workspaceId: guid(2) }, 201);
  });
  const { call, operation } = await connect(t, runtime);
  const select = ["response:definition.parts[].path"];
  const { result } = await call("operation_call", {
    ...await operation("fabric/365"), input: { "path:workspaceId": guid(1), "path:itemId": guid(3) }, select,
  });
  assert.ok(result);
  source = { ...reviewed, parts: [{ ...reviewed.parts[0], path: "revised.json", payload: Buffer.from("edited").toString("base64") }] };
  for (elapsed of [3599000, 3600000, 86400000]) {
    const saved = await call("operation_result", { result, select });
    assert.deepEqual(saved.response?.data.definition.parts, reviewed.parts.map(({ path }) => ({ path })), JSON.stringify(saved.error));
  }
  const composed = await call("operation_compose", {
    ...await operation("fabric/344"), input: { "path:workspaceId": guid(2), "body:displayName": "Sales copy", "body:type": "Report" }, from_result: {
      "body:definition.format": { result, path: "response:definition.format" },
      "body:definition.parts": { result, path: "response:definition.parts" },
    },
  });
  assert.ok(composed.digest, JSON.stringify(composed));
  const sent = await call("operation_send", { digest: composed.digest });
  assert.equal(sent.error, undefined);
  assert.equal(reads, 1);
  assert.deepEqual(sentDefinitions, [reviewed]);
});

test("each reviewed result stays available after hundreds of later reads", async (t) => {
  const seen = new Set();
  const sent = [];
  const definition = (item) => ({ format: "PBIR-Legacy", parts: [{ path: item + ".json", payload: Buffer.from(item).toString("base64"), payloadType: "InlineBase64" }] });
  const runtime = await corpusRuntime(t, async (address, init) => {
    const path = new URL(address).pathname;
    if (path.endsWith("/getDefinition")) {
      const item = path.split("/").at(-2);
      assert.ok(!seen.has(item), "each source report should be read once");
      seen.add(item);
      return json({ definition: definition(item) });
    }
    assert.equal(path, "/v1/workspaces/" + guid(2) + "/items");
    sent.push(JSON.parse(await new Response(init.body).text()).definition);
    return json({ id: guid(600), displayName: "Reviewed copy", type: "Report", workspaceId: guid(2) }, 201);
  });
  const { call, operation } = await connect(t, runtime);
  const source = await operation("fabric/365");
  const select = ["response:definition.parts[].path"];
  const handles = new Map();
  const first = guid(3);
  async function check(item) {
    const saved = await call("operation_result", { result: handles.get(item), select });
    assert.deepEqual(saved.response?.data.definition.parts, [{ path: item + ".json" }], JSON.stringify(saved.error));
  }
  for (let i = 0; i < 513; i++) {
    const item = guid(i + 3);
    const saved = await call("operation_call", { ...source, input: { "path:workspaceId": guid(1), "path:itemId": item }, select });
    assert.ok(saved.result, JSON.stringify(saved.error));
    handles.set(item, saved.result);
    if (handles.size === 256 || handles.size === 257) await check(first);
  }
  for (const item of handles.keys()) await check(item);
  const composed = await call("operation_compose", {
    ...await operation("fabric/344"), input: { "path:workspaceId": guid(2), "body:displayName": "Reviewed copy", "body:type": "Report" },
    from_result: {
      "body:definition.format": { result: handles.get(first), path: "response:definition.format" },
      "body:definition.parts": { result: handles.get(first), path: "response:definition.parts" },
    },
  });
  assert.ok(composed.digest, JSON.stringify(composed.error));
  const reply = await call("operation_send", { digest: composed.digest });
  assert.equal(reply.error, undefined);
  assert.equal(seen.size, handles.size);
  assert.deepEqual(sent, [definition(first)]);
});

test("a prepared report copy can wait for review and only its owner can send it once", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const invoker = { ...context };
  const reviewed = { format: "PBIR-Legacy", parts: [{ path: "report.json", payload: "e30=", payloadType: "InlineBase64" }] };
  let source = reviewed;
  let reads = 0;
  const writes = [];
  const runtime = await corpusRuntime(t, async (address, init) => {
    if (new URL(address).pathname.endsWith("/getDefinition")) {
      reads++;
      return json({ definition: source });
    }
    assert.equal(new URL(address).pathname, "/v1/workspaces/" + guid(2) + "/items");
    const body = JSON.parse(await new Response(init.body).text());
    writes.push(body);
    return json({ id: guid(4), displayName: body.displayName, type: "Report", workspaceId: guid(2) }, 201);
  }, { invocation: async () => ({ ...invoker }) });
  const { call, operation } = await connect(t, runtime);
  const { result } = await call("operation_call", {
    ...await operation("fabric/365"), input: { "path:workspaceId": guid(1), "path:itemId": guid(3) },
    select: ["response:definition.parts[].path"],
  });
  const create = await operation("fabric/344");
  for (const delay of [899000, 900000, 86400000]) {
    const displayName = "Sales copy " + delay;
    const prepared = await call("operation_compose", {
      ...create, input: { "path:workspaceId": guid(2), "body:displayName": displayName, "body:type": "Report" },
      from_result: {
        "body:definition.parts": { result, path: "response:definition.parts" },
        "body:definition.format": { result, path: "response:definition.format" },
      },
    });
    assert.ok(prepared.digest, JSON.stringify(prepared.error));
    const before = writes.length;
    now += delay;
    source = { ...reviewed, parts: [] };
    const send = () => call("operation_send", { digest: prepared.digest });
    invoker.account_id = "another reviewer";
    assert.equal((await send()).error?.code, "digest_unknown_or_expired");
    invoker.account_id = context.account_id;
    assert.equal(writes.length, before);
    const sent = await send();
    assert.equal(sent.http_status, 201, JSON.stringify(sent.error));
    assert.deepEqual(writes[before], { displayName, type: "Report", definition: reviewed });
    assert.equal((await send()).error?.code, "digest_unknown_or_expired");
    assert.equal(writes.length, before + 1);
    assert.equal(Object.hasOwn(prepared, "expires_in_ms"), false);
  }
  assert.equal(reads, 1);
});

test("all prepared report writes remain available after the entire set is reviewed", async (t) => {
  const owner = { ...context };
  const received = [];
  const runtime = await corpusRuntime(t, async (url, init) => {
    assert.equal(init.method, "POST");
    assert.equal(new URL(url).pathname, "/v1/workspaces/" + guid(1) + "/items");
    const body = JSON.parse(await new Response(init.body).text());
    received.push(body);
    return json({ id: guid(received.length + 1), displayName: body.displayName, type: "Report", workspaceId: guid(1) }, 201);
  }, { invocation: async () => ({ ...owner }) });
  const { call, operation } = await connect(t, runtime);
  const create = await operation("fabric/344");
  const expected = [];
  const handles = [];
  for (let i = 1; i <= 513; i++) {
    const displayName = "Migration report " + i;
    const parts = [{ path: "report.json", payload: Buffer.from(displayName).toString("base64"), payloadType: "InlineBase64" }];
    expected.push({ displayName, type: "Report", definition: { format: "PBIR-Legacy", parts } });
    const prepared = await call("operation_compose", { ...create, input: {
      "path:workspaceId": guid(1), "body:displayName": displayName, "body:type": "Report",
      "body:definition.format": "PBIR-Legacy", "body:definition.parts": parts,
    } });
    assert.ok(prepared.digest, JSON.stringify(prepared.error));
    handles.push(prepared.digest);
  }
  const send = (digest) => call("operation_send", { digest });
  assert.equal(received.length, 0);
  owner.account_id = "another reviewer";
  assert.equal((await send(handles[0])).error?.code, "digest_unknown_or_expired");
  owner.account_id = context.account_id;
  assert.equal(received.length, 0);
  const attempts = await Promise.all([send(handles[0]), send(handles[0])]);
  assert.equal(attempts.filter((reply) => reply.http_status === 201).length, 1);
  assert.equal(attempts.filter((reply) => reply.error?.code === "digest_unknown_or_expired").length, 1);
  for (const handle of handles.slice(1)) assert.equal((await send(handle)).http_status, 201);
  assert.deepEqual(received, expected);
});

test("a complete saved report definition can be reviewed and copied across the former review and input-count cutoffs", async (t) => {
  let definition;
  let reads = 0;
  const writes = [];
  const runtime = await corpusRuntime(t, async (url, init) => {
    if (new URL(url).pathname.endsWith("/getDefinition")) {
      reads++;
      return json({ definition });
    }
    assert.equal(new URL(url).pathname, "/v1/workspaces/" + guid(2) + "/items");
    writes.push(JSON.parse(await new Response(init.body).text()).definition);
    return json({ id: guid(4), displayName: "Sales copy", type: "Report", workspaceId: guid(2) }, 201);
  });
  const { call, operation } = await connect(t, runtime);
  const read = await operation("fabric/365");
  const create = await operation("fabric/344");
  const counts = [1398, 1399, 8190, 8191, 8192];
  for (const count of counts) {
    definition = { format: "PBIR", parts: Array.from({ length: count }, (_, i) => ({
      path: "definition/pages/" + String(Math.floor(i / 20)).padStart(4, "0") + "/visuals/" + String(i).padStart(5, "0") + "/visual.json",
      payload: Buffer.from(JSON.stringify({ name: "visual" + i })).toString("base64"), payloadType: "InlineBase64",
    })) };
    const saved = await call("operation_call", { ...read, input: { "path:workspaceId": guid(1), "path:itemId": guid(3) }, select: ["response:definition.parts[].path"] });
    const before = writes.length;
    const composed = await call("operation_compose", {
      ...create, input: { "path:workspaceId": guid(2), "body:displayName": "Sales copy", "body:type": "Report" },
      from_result: {
        "body:definition.format": { result: saved.result, path: "response:definition.format" },
        "body:definition.parts": { result: saved.result, path: "response:definition.parts" },
      },
    });
    assert.ok(composed.digest, JSON.stringify(composed.error));
    assert.equal(writes.length, before);
    const review = JSON.parse(await readFile(composed.review_file.path, "utf8"));
    assert.equal(review.request.body.displayName, "Sales copy");
    assert.deepEqual(review.request.body.definition.parts.map(({ path }) => path), definition.parts.map(({ path }) => path));
    assert.equal((await call("operation_send", { digest: composed.digest })).http_status, 201);
    assert.deepEqual(writes[before], definition);
  }
  assert.equal(reads, counts.length);
  assert.equal(writes.length, counts.length);
});

test("a long Fabric item list is validated through its last ID before one bulk write", async (t) => {
  const items = Array.from({ length: 32769 }, (_, i) => guid(i + 3));
  const writes = [];
  const runtime = await corpusRuntime(t, async (url, init) => {
    assert.equal(init.method, "POST");
    assert.equal(new URL(url).pathname, "/v1/workspaces/" + guid(1) + "/items/bulkMove");
    writes.push(JSON.parse(await new Response(init.body).text()));
    return json(undefined, 200);
  });
  const { call, operation } = await connect(t, runtime);
  const move = await operation("fabric/347");
  const prepare = (ids) => call("operation_compose", { ...move, input: {
    "path:workspaceId": guid(1), "body:targetFolderId": guid(2), "body:items": ids,
  } });
  const invalid = await prepare(items.with(-1, "invalid-id"));
  assert.equal(invalid.digest, undefined);
  assert.deepEqual(invalid.violations, [{ key: "body:items", path: "items[32768]", code: "constraint_violated", bound: "format" }]);
  const prepared = await prepare(items);
  assert.ok(prepared.digest, JSON.stringify(prepared.error));
  assert.equal(writes.length, 0);
  const review = JSON.parse(await readFile(prepared.review_file.path, "utf8"));
  assert.deepEqual(review.request.body.items, items);
  const sent = await call("operation_send", { digest: prepared.digest });
  assert.equal(sent.http_status, 200, JSON.stringify(sent.error));
  assert.deepEqual(writes, [{ targetFolderId: guid(2), items }]);
});
