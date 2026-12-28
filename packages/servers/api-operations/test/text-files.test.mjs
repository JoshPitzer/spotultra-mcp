import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { executionConfig, sourcesConfig } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { rulesDocument } from "./fixtures/rules.mjs";
import { context, signal } from "./support/fixtures.mjs";
import { settledRun } from "./support/runs.mjs";
import { createApiOperationsRuntime } from "./support/runtime.mjs";
import { writeFixtureOperation, writeCorpusFile as put } from "./support/synthetic-corpus.mjs";

const limit = executionConfig.downloads.file_in_reply_max_bytes;
const mediaType = "application/octet-stream";
const shape = sourcesConfig.shape;
const files = { 80: "log.txt", 81: "unstated.txt", 82: "other.txt", 83: undefined, 84: "headed.txt", 85: "required.txt", 86: "crowded.txt" };
const texts = ["80", "82", "84", "85", "86"];
const headed = "84";
const required = "85";
const crowded = "86";
const header = "x-ms-note";
const crowding = ["a", "b", "c"].map((letter) => `x-${letter.repeat(80)}`);
const headersOf = { [headed]: [header], [required]: [header], [crowded]: crowding };
const contracts = Object.entries(files).map(([number, name]) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: number, operation: `Things_GetLog${number}`, method: "GET", path: `/v1/logs${number}`, host: "api.fabric.microsoft.com", execution_identity: "either",
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "binary" }, ...(name === undefined ? {} : { private_artifact_output: { maximum_bytes: limit * 100, allowed_media_types: [mediaType], logical_filename: name, ...(texts.includes(number) ? { text: true } : {}) } }), ...(number in headersOf ? { headers: { members: headersOf[number].map((name) => ({ name, type: "string", always_present: number === required })) } } : {}) }] },
}));

const cause = "Error: [TABLE_OR_VIEW_NOT_FOUND] sales";
const noise = Array.from({ length: 3000 }, (_, index) => `${index} INFO scheduler: task finished in stage`);
const causeAt = 1700;
const large = noise.toSpliced(causeAt, 1, cause);
const handleStep = (total) => new RegExp(`\\b${total} lines\\b.*download\\.path.*operation_result`, "u");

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
  await put(root, sourcesConfig.layout.rules_file, rulesDocument());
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
  test(`a small file that the contract states to be text, ${files[number]}, is in the reply whole, whatever its media type`, async (t) => {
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

test("a file whose contract does not state it to be text stays out of the reply, with no handle", async (t) => {
  const { call } = await service(t, "first\nsecond");
  for (const number of [81, 83]) {
    const reply = await call(number);
    assert.deepEqual([reply.response, reply.result, reply.items, reply.next_step, reply.truncated], [undefined, undefined, undefined, undefined, false], JSON.stringify(reply));
    assert.equal(await readFile(reply.download.path, "utf8"), "first\nsecond");
  }
});

test("a text file at the size limit is in the first reply, and one byte more is not", async (t) => {
  const atLimit = "x".repeat(limit);
  const { response, items, truncated, next_step: next } = await (await service(t, atLimit)).call(80);
  assert.deepEqual([response.data, items, truncated, next], [atLimit, { total: 1, returned: 1 }, false, undefined]);
  const over = await (await service(t, `${atLimit}x`)).call(80);
  assert.deepEqual([over.response, over.items, over.truncated], [undefined, { total: 1, returned: 0 }, true]);
});

test("a large text file is not in the first reply whatever max_bytes is, and comes whole in one reply through the handle", async (t) => {
  const text = large.join("\n");
  assert.ok(Buffer.byteLength(text) > limit);
  const { call, read, calls } = await service(t, text);
  const sent = [{}, { max_bytes: limit * 10 }];
  for (const options of sent) {
    const reply = await call(80, options);
    assert.equal(reply.response, undefined);
    assert.equal(reply.truncated, true);
    assert.deepEqual(reply.items, { total: large.length, returned: 0 });
    assert.match(reply.next_step, handleStep(large.length));
    assert.equal(await readFile(reply.download.path, "utf8"), text);
    for (const asked of sent) {
      const page = await read(reply.result, asked);
      assert.equal(page.response.data, text);
      assert.equal(page.truncated, false);
      assert.deepEqual(page.items, { total: large.length, matched: large.length, offset: 0, returned: large.length });
    }
  }
  assert.equal(calls.length, sent.length);
});

test("a small text file larger than max_bytes is not shown and is read through the handle", async (t) => {
  const text = noise.slice(0, 100).join("\n");
  assert.ok(Buffer.byteLength(text) <= limit);
  const { call, read } = await service(t, text);
  const reply = await call(80, { max_bytes: 1000 });
  assert.equal(reply.response.data, null);
  assert.equal(reply.truncated, true);
  assert.deepEqual(reply.items, { total: 100, returned: 0 });
  assert.match(reply.next_step, handleStep(100));
  assert.equal(await readFile(reply.download.path, "utf8"), text);
  assert.equal((await read(reply.result)).response.data, text);
});

test("the lines of a large text file are found and read through the handle without another request", async (t) => {
  const { call, read, calls } = await service(t, large.join("\n"));
  const reply = await call(80);
  const found = await read(reply.result, { search: "error: [" });
  assert.deepEqual(found.response.data, [{ offset: causeAt, text: cause }]);
  assert.deepEqual(found.items, { total: large.length, matched: 1, offset: 0, returned: 1 });

  const around = await read(reply.result, { offset: causeAt - 2, max_items: 5 });
  assert.equal(around.response.data, large.slice(causeAt - 2, causeAt + 3).join("\n"));
  assert.deepEqual(around.items, { total: large.length, matched: large.length, offset: causeAt - 2, returned: 5, next_offset: causeAt + 3 });
  assert.deepEqual((await read(reply.result, { search: "no such text" })).response.data, []);
  assert.equal(calls.length, 1);
});

test("paging through a large text file returns every line once, each reply within max_bytes", async (t) => {
  const { call, read } = await service(t, large.join("\n"));
  const { result } = await call(80);
  for (const options of [{ max_bytes: 3000 }, { max_bytes: limit * 2 }, { search: "9", max_bytes: 1000 }]) {
    const seen = [];
    for (let offset = 0; offset !== undefined;) {
      const page = await read(result, { ...options, offset });
      assert.ok(Buffer.byteLength(JSON.stringify(page.response)) <= options.max_bytes, JSON.stringify(page.items));
      assert.equal(page.truncated, false);
      seen.push(...typeof page.response.data === "string" ? page.response.data.split("\n") : page.response.data.map((line) => line.text));
      offset = page.items.next_offset;
    }
    assert.deepEqual(seen, options.search === undefined ? large : large.filter((line) => line.includes(options.search)));
  }
});

test("a line larger than max_bytes is cut and marked, the next line follows it, and without max_bytes it is whole", async (t) => {
  const long = "é\"".repeat(limit);
  const { call, read } = await service(t, `before\n${long}\nafter`);
  const { result } = await call(80);
  assert.deepEqual((await read(result, { max_bytes: limit })).items, { total: 3, matched: 3, offset: 0, returned: 1, next_offset: 1 });
  for (const options of [{ offset: 1 }, { search: long.slice(0, 10) }]) {
    const cut = await read(result, { ...options, max_bytes: limit });
    const shown = options.search === undefined ? cut.response.data : cut.response.data[0].text;
    assert.equal(cut.truncated, true);
    assert.ok(shown.length > 0 && long.startsWith(shown));
    assert.ok(Buffer.byteLength(JSON.stringify(cut.response)) <= limit);
  }
  assert.equal((await read(result, { offset: 2 })).response.data, "after");
  const whole = await read(result, { offset: 1, max_items: 1 });
  assert.deepEqual([whole.response.data === long, whole.truncated], [true, false]);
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

test("a reply whose left-out header names alone pass max_bytes says the preview is omitted and shows no line", async (t) => {
  const { call, read } = await service(t, large.join("\n"), mediaType, Object.fromEntries(crowding.map((name) => [name, "n"])));
  const { result } = await call(crowded);
  const reply = await read(result, { max_bytes: 256 });
  assert.deepEqual(reply.response, { data: "", headers_left_out: crowding, truncated: true, truncated_paths: [], projection_outcome: "preview_omitted" });
  assert.deepEqual(reply.items, { total: large.length, matched: large.length, offset: 0, returned: 0, next_offset: 0 });
});

test("the lines of a file are refused when a header the contract requires was not sent", async (t) => {
  const { call, read } = await service(t, large.join("\n"));
  const { result } = await call(required);
  const reply = await read(result);
  assert.deepEqual([reply.error.code, reply.header, reply.response], ["api_response_invalid", header, undefined], JSON.stringify(reply));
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

test("a planned run shows a small text file, and gives the path and handle for one that is large or larger than max_bytes", async (t) => {
  const small = await service(t, `first\n${cause}`);
  const shown = await small.run([80]);
  assert.equal(shown.status, "completed", JSON.stringify(shown));
  assert.equal(shown.result.response.data, `first\n${cause}`);

  const both = await small.run([80, 82]);
  for (const step of ["g1", "g2"]) assert.deepEqual(both.goal_results[step], { total: 1, records: [`first\n${cause}`] });

  for (const [held, options] of [[large, {}], [large, { max_bytes: limit * 10 }], [[...noise.slice(0, 100), cause], { max_bytes: 1000 }]]) {
    const text = held.join("\n");
    const { run, read } = await service(t, text);
    const single = (await run([80], options)).result;
    const several = await run([80, 82, 81], options);
    assert.equal(several.status, "completed", JSON.stringify(several));
    const { g1, g2, g3 } = several.goal_results;
    for (const reply of [single, g1, g2]) {
      assert.deepEqual(reply.items, { total: held.length, returned: 0 }, JSON.stringify(reply));
      assert.equal(reply.truncated, true);
      assert.equal(reply.records, undefined);
      assert.match(reply.next_step, handleStep(held.length));
      assert.equal(await readFile(reply.download.path, "utf8"), text);
      assert.deepEqual((await read(reply.result, { search: cause })).response.data, [{ offset: held.indexOf(cause), text: cause }]);
      assert.equal((await read(reply.result)).response.data, text);
    }
    assert.deepEqual(Object.keys(g3), ["download"]);
  }
});
