import assert from "node:assert/strict";
import test from "node:test";
import { corpusReader } from "./support/corpus-reader.mjs";
import { loadGaps } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";

const file = "capability-gaps.json";
const live = [{ id: "fabric/71", retired: false }, { id: "fabric/70", retired: false }, { id: "fabric/72", retired: false }, { id: "fabric/99", retired: true }];

function gapsDocument(overrides = {}) {
  return {
    document: "capability-gaps",
    gaps: [{
      id: "connection-sharing-test", capability: "Give a person access to one connection.",
      phrases: ["share connection", "connection permission", "share lakehouse", "direct access"],
      statement: "Not offered through the public API in this test.",
      evidence: [{ source: "https://learn.microsoft.com/example", says: "A page that says so." }],
      nearest: [{ operation: "fabric/72", gives: "Reads one connection." }],
      not: [{ operation: "fabric/71", is: "Deletes a connection; it shares nothing." }],
      ...overrides,
    }],
  };
}

test("the gaps file is optional, and a valid one is loaded and counted", async () => {
  const absent = await loadGaps(corpusReader(file, undefined), live);
  assert.equal(absent.status, "absent");
  assert.equal(absent.count, 0);
  const gaps = await loadGaps(corpusReader(file, gapsDocument()), live);
  assert.equal(gaps.status, "available");
  assert.equal(gaps.count, 1);
  const blank = await loadGaps(corpusReader(file, gapsDocument({ phrases: [" "] })), live);
  assert.equal(blank.status, "unavailable");
  assert.match(blank.reason, /has no phrase/u);
});

test("a gaps file naming a retired or unknown operation is refused with the reason", async () => {
  const retired = await loadGaps(corpusReader(file, gapsDocument({ nearest: [{ operation: "fabric/99", gives: "gone" }] })), live);
  assert.equal(retired.status, "unavailable");
  assert.equal(retired.code, "capability_gaps_unavailable");
  assert.match(retired.reason, /operation fabric\/99 is not a live operation/u);
  const broken = await loadGaps(corpusReader(file, "{"), live);
  assert.equal(broken.status, "unavailable");
});

test("a search carries no gap answer, and reports a gaps file that could not be used", async () => {
  const catalog = { search: async (dimensions) => ({ dimensions, filters: {}, total: 1, offset: 0, limit: 20, items: [{ id: "fabric/71" }], next_offset: null }) };
  const sources = { status: "unavailable", failures: [], operation: () => undefined };
  const gaps = await loadGaps(corpusReader(file, gapsDocument()), live);
  const result = await operationHandlers.operation_search({ gaps, catalog, sources }, { dimensions: ["share", "connection", "whole", null, "workspace", null, "user"] });
  assert.equal(result.capability_gaps, undefined);
  assert.deepEqual(result.items, { columns: ["id"], rows: [["fabric/71"]] });
  assert.deepEqual([result.filters, result.offset, result.next_offset, result.limit], [undefined, undefined, undefined, 20]);
  assert.equal(result.capability_gaps_unavailable, undefined);
  const broken = await loadGaps(corpusReader(file, "{"), live);
  const refused = await operationHandlers.operation_search({ gaps: broken, catalog, sources }, { dimensions: ["share", "connection", "whole", null, "workspace", null, "user"] });
  assert.equal(typeof refused.capability_gaps_unavailable, "string");
});

test("the corpus reader fake matches the filename and preserves document serialization", async () => {
  for (const path of ["other.json", `./${file}`]) {
    await assert.rejects(corpusReader(file, {})(path), { message: "missing", code: "ENOENT" });
  }
  await assert.rejects(corpusReader(file, undefined)(file), { message: "missing", code: "ENOENT" });
  for (const document of ["", "{ invalid JSON", { value: [1, null, "x"] }, null, false, 0]) {
    assert.equal(await corpusReader(file, document)(file), typeof document === "string" ? document : JSON.stringify(document));
  }
  const document = { value: 1 };
  const read = corpusReader(file, document);
  document.value = 2;
  assert.equal(await read(file), '{"value":2}');
  const circular = {};
  circular.self = circular;
  await assert.rejects(corpusReader(file, circular)(file), TypeError);
});
