import assert from "node:assert/strict";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createApiOperationsServer } from "../dist/src/index.js";
import { corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

test("the public matcher can verify a report beyond record 1,000 and distinguishes partial searches", async (t) => {
  let body;
  let serviceCalls = 0;
  const api = await corpusRuntime(t, () => { serviceCalls++; return json(body); });
  const server = createApiOperationsServer(api);
  const client = new Client({ name: "response-match-test", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [request, reply] = InMemoryTransport.createLinkedPair();
  await server.connect(reply);
  await client.connect(request);
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0]?.text);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  const id = "power-bi/198";
  const form = await call("operation_form", { id });
  const match = { path: "response:value[].name", equals: "Quarterly Sales" };
  const base = { id, operation_sha256: form.operation_sha256, input: { "path:groupId": guid(1) }, match, select: [match.path], max_items: 1 };
  const records = (count, hits) => Array.from({ length: count }, (_, index) => ({
    id: guid(index + 2), name: hits.includes(index) ? match.equals : "Other report",
  }));
  for (const [hits, outcome, scanned] of [
    [[1000], "unique", 1500], [[0], "unique", 1500], [[], "no_match", 1500], [[0, 1000], "multiple_matches", 1001],
  ]) {
    body = { value: records(1500, hits) };
    const result = await call("operation_call", base);
    assert.equal(result.response.match_outcome, outcome);
    assert.equal(result.response.scanned_items, scanned);
    assert.equal(result.response.scan_complete, outcome !== "multiple_matches");
    if (outcome === "unique") {
      assert.deepEqual(result.response.data.value, [{ name: match.equals }]);
      const before = serviceCalls;
      const saved = await call("operation_result", { result: result.result, where: [match], select: [match.path] });
      assert.equal(saved.items.matched, 1);
      assert.equal(serviceCalls, before);
    }
  }

  for (const [count, hits, outcome, scanned] of [
    [2049, [0], "unique", 2049],
    [2049, [0, 2048], "multiple_matches", 2049],
    [12000, [11999], "unique", 12000],
    [12000, [], "no_match", 12000],
    [12000, [3, 9810], "multiple_matches", 9811],
  ]) {
    body = { value: records(count, hits) };
    const before = serviceCalls;
    const args = outcome === "multiple_matches" ? { ...base, match: { ...match, slice_ms: 1 } } : base;
    const result = await call("operation_call", args);
    assert.equal(serviceCalls, before + 1);
    assert.equal(result.response.match_outcome, outcome);
    assert.equal(result.response.scanned_items, scanned);
    assert.equal(result.response.scan_complete, outcome !== "multiple_matches");
    if (outcome === "unique") assert.deepEqual(result.response.data.value, [{ name: match.equals }]);
  }

  const fabric = "fabric/106";
  const fabricForm = await call("operation_form", { id: fabric });
  body = { value: Array.from({ length: 4500 }, (_, index) => ({ id: guid(index + 1), displayName: index ? "Other" : "Sales", type: "Workspace" })), continuationToken: "more" };
  const partial = await call("operation_call", { id: fabric, input: {}, operation_sha256: fabricForm.operation_sha256, match: { path: "response:value[].displayName", equals: "Sales" } });
  assert.equal(partial.response.match_outcome, "match_incomplete");
  assert.equal(partial.response.scan_complete, false);
  assert.equal(partial.response.stop_reason, "collection_incomplete");
});
