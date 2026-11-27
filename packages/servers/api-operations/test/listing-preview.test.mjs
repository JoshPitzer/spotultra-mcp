import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";

const id = "onelake/72";
const workspace = "00000000-0000-0000-0000-000000000000";
const lakehouse = "00000000-0000-0000-0000-000000000001";
const select = ["name", "isDirectory"];
const continuation = { "x-ms-continuation": "continuation-token-from-the-service" };

function listing(count, name = (index) => `${lakehouse}/Tables/table_${String(index).padStart(4, "0")}/_delta_log/00000000000000000000.json`) {
  return Array.from({ length: count }, (_, index) => ({ name: name(index), isDirectory: index % 3 === 0 ? "true" : "false", contentLength: "1024", lastModified: "Thu, 26 Nov 2026 00:00:00 GMT", etag: "0x0", owner: "owner", group: "group", permissions: "rwxr-x---" }));
}

async function read(t, paths, limits, selection = select, headers = continuation) {
  const requests = [];
  const api = await corpusRuntime(t, async (url) => { requests.push(String(url)); return json({ paths }, 200, headers); });
  const result = await operationHandlers.operation_call(api, { id, operation_sha256: api.catalog.entry(id).contract_sha256, input: { "path:workspaceGUID": workspace, "query:directory": `${lakehouse}/Tables`, "query:recursive": true }, ...(selection.length === 0 ? {} : { select: selection }), ...limits }, signal);
  assert.equal(result.code, undefined, JSON.stringify(result));
  const preview = JSON.stringify(result.response);
  return { result, requests, api, bytes: Buffer.byteLength(preview, "utf8"), characters: preview.length, returned: result.response.data.paths.length };
}

function selected(paths, count) {
  return paths.slice(0, count).map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory === "true" }));
}

for (const [owner, count] of [["ERP", 1240], ["Financial", 881]]) {
  test(`a ${owner}-sized listing with an explicit selection returns, on one read, a preview (the reply's response member with its headers) within max_items and max_bytes, and saves the whole listing`, async (t) => {
    const paths = listing(count);
    const { result, requests, api, bytes, returned } = await read(t, paths, { max_items: 100, max_bytes: 1000 });
    assert.equal(requests.length, 1);
    assert.ok(bytes <= 1000, `response member of ${bytes} bytes`);
    assert.ok(returned > 0 && returned <= 100);
    assert.deepEqual(result.response.data.paths, selected(paths, returned));
    assert.deepEqual(result.items, { total: count, returned });
    assert.equal(result.response.truncated, true);
    assert.deepEqual(result.response.headers, continuation);
    assert.equal(JSON.parse(await readFile(result.download.path, "utf8")).paths.length, count);
    const rest = await operationHandlers.operation_result(api, { result: result.result, offset: returned, select, max_items: 1 }, signal);
    assert.deepEqual(rest.response.data.paths, selected(paths.slice(returned), 1));
    assert.equal(requests.length, 1);
  });
}

async function boundary(t, paths) {
  const sized = await read(t, paths, { max_items: 5, max_bytes: 32768 });
  assert.deepEqual(sized.result.response.headers, continuation);
  const exact = await read(t, paths, { max_items: 100, max_bytes: sized.bytes });
  assert.equal(exact.returned, 5);
  assert.equal(exact.bytes, sized.bytes);
  const under = await read(t, paths, { max_items: 100, max_bytes: sized.bytes - 1 });
  assert.equal(under.returned, 4);
  assert.ok(under.bytes < sized.bytes);
}

test("a preview whose serialized response member, headers included, fills max_bytes exactly keeps its entries, and one byte less keeps one entry fewer", async (t) => {
  await boundary(t, listing(40));
});

test("multibyte names are counted in UTF-8 bytes, not characters, at the boundary", async (t) => {
  const paths = listing(40, (index) => `${lakehouse}/Tables/販売_ü_${index}/_delta_log/00000000000000000000.json`);
  await boundary(t, paths);
  const { bytes, characters, returned } = await read(t, paths, { max_items: 100, max_bytes: 1000 });
  assert.ok(bytes <= 1000);
  assert.ok(returned > 0 && bytes > characters, `${bytes} bytes for ${characters} characters`);
});

test("a first entry larger than max_bytes gives an empty preview with returned 0 and the saved reference", async (t) => {
  const paths = [{ ...listing(1)[0], name: `${lakehouse}/Tables/${"x".repeat(2000)}` }, ...listing(10)];
  const { result, requests, bytes } = await read(t, paths, { max_items: 100, max_bytes: 1000 });
  assert.equal(requests.length, 1);
  assert.ok(bytes <= 1000);
  assert.deepEqual(result.response.data.paths, []);
  assert.deepEqual(result.items, { total: 11, returned: 0 });
  assert.match(result.result, /^[0-9a-f]{64}$/u);
  assert.equal(JSON.parse(await readFile(result.download.path, "utf8")).paths.length, 11);
});

test("on the default selection too, the reply's response member, headers and wrapper included, stays within max_bytes", async (t) => {
  for (const maxBytes of [1000, 2048, 4096]) {
    const { result, requests, bytes, returned } = await read(t, listing(881), { max_items: 100, max_bytes: maxBytes }, []);
    assert.equal(requests.length, 1);
    assert.ok(bytes <= maxBytes, `preview of ${bytes} bytes for ${maxBytes}`);
    assert.deepEqual(result.items, { total: 881, returned });
    assert.deepEqual(result.response.headers, continuation);
  }
});

test("a header too long to fit beside even an empty preview is left out and named, and the read keeps its saved result", async (t) => {
  const long = { "x-ms-continuation": "c".repeat(600) };
  const paths = listing(30);
  const { result, requests, api, bytes, returned } = await read(t, paths, { max_items: 100, max_bytes: 500 }, select, long);
  assert.equal(requests.length, 1);
  assert.ok(bytes <= 500, `response member of ${bytes} bytes`);
  assert.equal(result.response.headers, undefined);
  assert.deepEqual(result.response.headers_left_out, ["x-ms-continuation"]);
  assert.equal(typeof result.response.headers_left_out_reason, "string");
  assert.deepEqual(result.response.data.paths, selected(paths, returned));
  assert.deepEqual(result.items, { total: 30, returned });
  assert.match(result.result, /^[0-9a-f]{64}$/u);
  assert.equal(JSON.parse(await readFile(result.download.path, "utf8")).paths.length, 30);
  const saved = await operationHandlers.operation_result(api, { result: result.result, select, max_items: 1, max_bytes: 2048 }, signal);
  assert.deepEqual(saved.response.headers, long);
  assert.equal(requests.length, 1);
});

test("at every budget the request accepts, down to the smallest, a read whose fixed preview cannot fit still returns its saved result and says the preview was left out", async (t) => {
  const long = { "x-ms-continuation": "c".repeat(600) };
  const paths = listing(30);
  for (const maxBytes of [256, 300, 400]) {
    const { result, requests, api } = await read(t, paths, { max_items: 100, max_bytes: maxBytes }, select, long);
    assert.equal(requests.length, 1);
    assert.match(result.result, /^[0-9a-f]{64}$/u, String(maxBytes));
    assert.equal(JSON.parse(await readFile(result.download.path, "utf8")).paths.length, 30);
    assert.equal(result.response.headers, undefined);
    assert.deepEqual(result.response.headers_left_out, ["x-ms-continuation"]);
    assert.ok(Buffer.byteLength(JSON.stringify(result.response), "utf8") <= maxBytes, String(maxBytes));
    const saved = await operationHandlers.operation_result(api, { result: result.result, select, max_items: 1, max_bytes: 2048 }, signal);
    assert.deepEqual(saved.response.headers, long);
  }
});

test("a body too large for even the smallest budget keeps its saved result, with the preview marked as left out", async (t) => {
  const requests = [];
  const body = { status: "Succeeded", createdTimeUtc: "2026-11-27T02:07:49.9509499", lastUpdatedTimeUtc: "2026-11-27T02:07:50.2881322", percentComplete: 100, error: { errorCode: "x".repeat(400), message: "y".repeat(400) } };
  const api = await corpusRuntime(t, async (url) => { requests.push(String(url)); return json(body, 200); });
  const result = await operationHandlers.operation_call(api, { id: "fabric/91", operation_sha256: api.catalog.entry("fabric/91").contract_sha256, input: { "path:operationId": workspace }, max_bytes: 256 }, signal);
  assert.equal(result.code, undefined, JSON.stringify(result));
  assert.equal(requests.length, 1);
  assert.equal(result.response.projection_outcome, "preview_omitted");
  assert.equal(result.response.data, null);
  assert.match(result.result, /^[0-9a-f]{64}$/u);
  assert.deepEqual(JSON.parse(await readFile(result.download.path, "utf8")), body);
});
