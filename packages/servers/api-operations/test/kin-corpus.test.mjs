import assert from "node:assert/strict";
import test from "node:test";
import { corpusRoot, corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";
import { inspectCorpus } from "../dist/src/index.js";

const paths = new Map([
  ["/v1/capacities", "fabric/1"],
  ["/v1.0/myorg/capacities", "power-bi/75"],
  ["/v1/deploymentPipelines", "fabric/27"],
  ["/v1.0/myorg/pipelines", "power-bi/252"],
]);

test("the installed corpus supplements capacities one way and pipelines both ways", async (t) => {
  const inspection = await inspectCorpus(corpusRoot);
  assert.equal(inspection.valid, true, inspection.problem);
  assert.deepEqual(inspection.in_kind, { status: "available", reads: 3 });
  const calls = [];
  const same = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const runtime = await corpusRuntime(t, (url, init) => {
    assert.equal(init.method, "GET");
    const id = paths.get(new URL(url).pathname);
    assert.ok(id);
    calls.push(id);
    const value = [{ id: same, displayName: id }];
    if (calls.length > 1) value.push({ id: other, displayName: "More", state: "Active", description: "Second" });
    return json({ value });
  });
  for (const [id, peer] of [["fabric/1"], ["power-bi/75", "fabric/1"], ["fabric/27", "power-bi/252"], ["power-bi/252", "fabric/27"]]) {
    calls.length = 0;
    const run = await settledRun(runtime, { goal: { operations: [id] }, answers: {} }, signal);
    assert.equal(run.status, "completed", JSON.stringify(run.error));
    assert.deepEqual(calls, peer ? [id, peer] : [id]);
    assert.equal(run.result.records[0].displayName, id);
    assert.equal(run.result.total, peer ? 2 : 1);
    if (peer) {
      assert.equal(run.result.in_kind_complete, true);
      assert.equal(run.result.in_kind[0].matched, 1);
      assert.equal(run.result.in_kind[0].added, 1);
      assert.equal(run.result.records[1].id, other);
      if (id === "power-bi/75") assert.equal(run.result.records[1].state, "Active");
      else assert.equal(run.result.records[1].description, "Second");
    }
  }
});
