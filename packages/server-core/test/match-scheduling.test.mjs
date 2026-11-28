import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { projectResponse } from "../dist/src/execution/projection.js";
import { scanResponseMatch } from "../dist/src/responses/match-scan.js";

const settings = JSON.parse(await readFile(new URL("../config/execution/settings.json", import.meta.url)));
const path = "response:value[].name";
const contract = loadOperationContractJson(JSON.stringify({
  document: "operation-contract", plane: "Fabric", spotultra_id: "1", operation: "Reports_List", method: "GET",
  path: "/v1/reports", host: "api.fabric.microsoft.com", execution_identity: "either",
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [
    { name: "summary", type: "string", always_present: false },
    { name: "value", type: "array", always_present: true, items: { type: "object", members: [{ name: "name", type: "string", always_present: true }] } },
  ] }] },
}), settings.contract);

test("matching yields to pending work and observes cancellation between slices", async () => {
  const limits = { ...settings.limits, projection: { ...settings.limits.projection, workUnits: 4 } };
  const controller = new AbortController();
  const stop = setImmediate(() => controller.abort());
  try {
    await assert.rejects(projectResponse({ limits }, contract, { status: 200, headers: {}, body: { value: Array.from({ length: 100 }, () => ({ name: "Other" })) } },
      new Map(), { select: [path], maxItems: 1, maxBytes: 8192, match: { path, equals: "Sales" } }, { signal: controller.signal }), { code: "operation_cancelled" });
  } finally { clearImmediate(stop); }
});

test("elapsed time changes how many comparisons fit in a slice and the next slice begins at the saved offset", (t) => {
  let elapsed = 0;
  let comparisonTime = 1;
  t.mock.method(performance, "now", () => { elapsed += comparisonTime; return elapsed; });
  const data = { value: Array.from({ length: 40 }, (_, i) => ({ name: i === 2 || i === 30 ? "Sales" : "Other" })) };
  const match = { rootArray: false, collectionPath: "value", collectionAlwaysPresent: true, leafPath: "name", leafType: "string", leafAlwaysPresent: true, equals: "Sales", sliceMs: 8 };
  const scan = (slice) => scanResponseMatch(data, match, new Set(), true, "collection_incomplete", settings.limits.projection, slice);
  const first = {};
  assert.equal(scan(first).metadata.stopReason, "match_slice_time");
  assert.equal(first.next.matchedIndex, 2);
  comparisonTime = 4;
  const second = { from: first.next };
  assert.equal(scan(second).metadata.stopReason, "match_slice_time");
  assert.ok(second.next.offset - first.next.offset < first.next.offset);
  assert.equal(second.next.matchedIndex, 2);
  comparisonTime = 0;
  const final = scan({ from: second.next });
  assert.deepEqual(final.metadata, { matchOutcome: "multiple_matches", scannedItems: 31, scanComplete: false, stopReason: "second_match" });
});


test("a verified name match survives a separate byte limit on the displayed response", async () => {
  const input = { limits: settings.limits };
  const policy = { select: [path, "response:summary"], maxItems: 1, maxBytes: 512, match: { path, equals: "Sales" } };
  const value = Array.from({ length: 5000 }, (_, i) => ({ name: i === 4999 ? "Sales" : "Other" }));
  const result = await projectResponse(input, contract, { status: 200, headers: {}, body: { summary: "x".repeat(10000), value } }, new Map(), policy);
  assert.equal(result.match_outcome, "unique");
  assert.equal(result.scanned_items, 5000);
  assert.equal(result.scan_complete, true);
  assert.equal(result.truncated, true);
});
