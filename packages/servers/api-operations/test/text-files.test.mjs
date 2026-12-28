import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { executionConfig, sourcesConfig } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { context, signal } from "./support/fixtures.mjs";
import { settledRun } from "./support/runs.mjs";
import { createApiOperationsRuntime } from "./support/runtime.mjs";
import { writeFixtureOperation, writeCorpusFile as put } from "./support/synthetic-corpus.mjs";

const limit = executionConfig.downloads.file_in_reply_max_bytes;
const mediaType = "application/octet-stream";
const shape = sourcesConfig.shape;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, content: lines, same_record: lines, person: lines, basis: "basis",
};
const files = { 80: "log.txt", 81: "log.bin", 82: "other.txt", 83: undefined, 84: "headed.txt" };
const headed = "84";
const header = "x-ms-note";
const contracts = Object.entries(files).map(([number, name]) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: number, operation: `Things_GetLog${number}`, method: "GET", path: `/v1/logs${number}`, host: "api.fabric.microsoft.com", execution_identity: "either",
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "binary" }, ...(name === undefined ? {} : { private_artifact_output: { maximum_bytes: limit * 100, allowed_media_types: [mediaType], logical_filename: name } }), ...(number === headed ? { headers: { members: [{ name: header, type: "string", always_present: false }] } } : {}) }] },
}));

const cause = "Error: [TABLE_OR_VIEW_NOT_FOUND] sales";
const noise = Array.from({ length: 3000 }, (_, index) => `${index} INFO scheduler: task finished in stage`);
const causeAt = 1700;
const large = noise.toSpliced(causeAt, 1, cause);

async function service(t, body, type = mediaType, headers = {}) {
  const root = await mkdtemp(join(tmpdir(), "text-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "text-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  await put(root, "index.json", { ids: { fabric: Object.fromEntries(contracts.map(({ spotultra_id: number }) => [number, { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" }])) } });
  for (const contract of contracts) {
    const folder = `fabric/${contract.spotultra_id}`;
    await writeFixtureOperation(root, folder, contract);
    await put(root, `${folder}/what-it-does.md`, `---\ncapability: things/log/get\npath: ${contract.path}\n---\n\n## What it does\n\nReads a log.\n`);
    await put(root, `${folder}/search-terms.md`, "## Search terms\n\n1. log\n");
    await put(root, `${folder}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: "Fabric", spotultra_id: contract.spotultra_id, rules: "value-source-rules.json", members: [] });
  }
  await copyServiceDiagnostics(root);
  await put(root, sourcesConfig.layout.rules_file, rules);
  const calls = [];
  const api = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" },
    fetch: async (url) => { calls.push(url); return new Response(body, { status: 200, headers: { "content-type": type, ...headers } }); },
  });
  t.after(() => api.close());
  return {
    calls,
    call: (number, options = {}) => operationHandlers.operation_call(api, { id: `fabric/${number}`, ...options }, signal),
    read: (result, options = {}) => operationHandlers.operation_result(api, { result, ...options }, signal),
    run: (numbers, options = {}) => settledRun(api, { goal: { operations: numbers.map((number) => `fabric/${number}`) }, ...options }, signal),
  };
}

for (const number of [80, 82]) {
  test(`a small file that the contract names ${files[number]} is in the reply whole, whatever its media type`, async (t) => {
    const text = `first\r\n  second é\n\n${cause}`;
    for (const type of [mediaType, "text/plain", "application/json"]) {
      const { call } = await service(t, `${text}\n`, type);
      const reply = await call(number);
      assert.equal(reply.response.data, text, JSON.stringify(reply));
      assert.equal(reply.truncated, false);
      assert.deepEqual(reply.items, { total: 4, returned: 4 });
      assert.equal(reply.next_step, undefined);
      assert.equal(await readFile(reply.download.path, "utf8"), `${text}\n`);
    }
  });
}

test("a file whose contract names another extension or no name stays out of the reply, with no handle", async (t) => {
  const { call } = await service(t, "first\nsecond");
  for (const number of [81, 83]) {
    const reply = await call(number);
    assert.deepEqual([reply.response, reply.result, reply.items, reply.next_step, reply.truncated], [undefined, undefined, undefined, undefined, false], JSON.stringify(reply));
    assert.equal(await readFile(reply.download.path, "utf8"), "first\nsecond");
  }
});

test("a large text file is not shown, and its lines are found and read through the handle without another request", async (t) => {
  const text = large.join("\n");
  assert.ok(Buffer.byteLength(text) > limit);
  const { call, read, calls } = await service(t, text);
  const reply = await call(80);
  assert.equal(reply.response, undefined);
  assert.equal(reply.truncated, true);
  assert.deepEqual(reply.items, { total: large.length, returned: 0 });
  assert.match(reply.next_step, new RegExp(`${large.length} lines.*operation_result`, "u"));
  assert.equal(await readFile(reply.download.path, "utf8"), text);

  const found = await read(reply.result, { search: "error: [" });
  assert.deepEqual(found.response.data, [{ offset: causeAt, text: cause }]);
  assert.deepEqual(found.items, { total: large.length, matched: 1, offset: 0, returned: 1 });

  const around = await read(reply.result, { offset: causeAt - 2, max_items: 5 });
  assert.equal(around.response.data, large.slice(causeAt - 2, causeAt + 3).join("\n"));
  assert.deepEqual(around.items, { total: large.length, matched: large.length, offset: causeAt - 2, returned: 5, next_offset: causeAt + 3 });
  assert.deepEqual((await read(reply.result, { search: "no such text" })).response.data, []);
  assert.equal(calls.length, 1);
});

test("paging through a large text file returns every line once, each reply within the size", async (t) => {
  const { call, read } = await service(t, large.join("\n"));
  const { result } = await call(80);
  for (const options of [{}, { max_bytes: 3000 }, { search: "9" }, { search: "9", max_bytes: 1000 }]) {
    const seen = [];
    for (let offset = 0; offset !== undefined;) {
      const page = await read(result, { ...options, offset });
      assert.ok(Buffer.byteLength(JSON.stringify(page.response)) <= (options.max_bytes ?? limit), JSON.stringify(page.items));
      assert.equal(page.truncated, false);
      seen.push(...typeof page.response.data === "string" ? page.response.data.split("\n") : page.response.data.map((line) => line.text));
      offset = page.items.next_offset;
    }
    assert.deepEqual(seen, options.search === undefined ? large : large.filter((line) => line.includes(options.search)));
  }
});

test("a text larger than max_bytes is not shown and is read through the handle", async (t) => {
  const text = noise.slice(0, 100).join("\n");
  const { call, read } = await service(t, text);
  const reply = await call(80, { max_bytes: 1000 });
  assert.equal(reply.response.data, null);
  assert.equal(reply.truncated, true);
  assert.deepEqual(reply.items, { total: 100, returned: 0 });
  assert.equal((await read(reply.result)).response.data, text);
});

test("a line larger than a reply is cut and marked, and the next line follows it", async (t) => {
  const long = "é\"".repeat(limit);
  const { call, read } = await service(t, `before\n${long}\nafter`);
  const { result } = await call(80);
  assert.deepEqual((await read(result)).items, { total: 3, matched: 3, offset: 0, returned: 1, next_offset: 1 });
  for (const options of [{ offset: 1 }, { search: long.slice(0, 10) }]) {
    const cut = await read(result, options);
    const shown = options.search === undefined ? cut.response.data : cut.response.data[0].text;
    assert.equal(cut.truncated, true);
    assert.ok(shown.length > 0 && long.startsWith(shown));
    assert.ok(Buffer.byteLength(JSON.stringify(cut.response)) <= limit);
  }
  assert.equal((await read(result, { offset: 2 })).response.data, "after");
});

test("response headers give way to the lines within max_bytes, and a reply with no room for a line returns none", async (t) => {
  const maxBytes = 256;
  const opened = async (note) => {
    const { call, read } = await service(t, large.join("\n"), mediaType, { [header]: note });
    const { result } = await call(headed);
    return (options) => read(result, options);
  };
  const frame = (await (await opened("n"))({ max_items: 1 })).response;
  const room = maxBytes - Buffer.byteLength(JSON.stringify({ ...frame, data: "" }));
  const crowded = await (await opened("n".repeat(room + 1)))({ max_bytes: maxBytes });
  assert.deepEqual([crowded.items.returned, crowded.items.next_offset, crowded.truncated], [0, 0, true], JSON.stringify(crowded));
  const dropped = await (await opened("n".repeat(maxBytes)))({ max_bytes: maxBytes });
  assert.ok(dropped.items.returned > 0 && large.join("\n").startsWith(dropped.response.data), JSON.stringify(dropped));
  assert.ok(Buffer.byteLength(JSON.stringify(dropped.response)) <= maxBytes);
});

test("bytes that are not text do not hide the rest, and the saved file keeps them", async (t) => {
  const body = Buffer.concat([Buffer.from("before "), Buffer.from([0xff]), Buffer.from(`\n${cause}`)]);
  const { call } = await service(t, body);
  const reply = await call(80);
  assert.equal(reply.response.data, `before \ufffd\n${cause}`);
  assert.deepEqual(await readFile(reply.download.path), body);
});

test("an empty text file has no lines", async (t) => {
  const { call } = await service(t, "");
  const reply = await call(80);
  assert.equal(reply.error, undefined, JSON.stringify(reply));
  assert.equal(reply.response.data, "");
  assert.deepEqual(reply.items, { total: 0, returned: 0 });
  assert.equal(reply.next_step, undefined);
});

test("fields and conditions are refused for a text file", async (t) => {
  const { call, read } = await service(t, large.join("\n"));
  const { result } = await call(80);
  for (const options of [{ select: ["text"] }, { where: [{ path: "response:text", contains: "x" }] }]) assert.notEqual((await read(result, options)).error, undefined);
});

test("a planned run shows a small text file and gives the handle for a large one", async (t) => {
  const small = await service(t, `first\n${cause}`);
  const shown = await small.run([80]);
  assert.equal(shown.status, "completed", JSON.stringify(shown));
  assert.equal(shown.result.response.data, `first\n${cause}`);

  const both = await small.run([80, 82]);
  for (const step of ["g1", "g2"]) assert.deepEqual(both.goal_results[step], { total: 1, records: [`first\n${cause}`] });

  const big = await service(t, large.join("\n"));
  const single = (await big.run([80])).result;
  const several = await big.run([80, 82, 81]);
  assert.equal(several.status, "completed", JSON.stringify(several));
  const { g1, g2, g3 } = several.goal_results;
  for (const reply of [single, g1, g2]) {
    assert.deepEqual(reply.items, { total: large.length, returned: 0 }, JSON.stringify(reply));
    assert.match(reply.next_step, /operation_result/u);
    assert.notEqual(reply.download.path, undefined);
    assert.deepEqual((await big.read(reply.result, { search: cause })).response.data, [{ offset: causeAt, text: cause }]);
  }
  assert.deepEqual(Object.keys(g3), ["download"]);
});
