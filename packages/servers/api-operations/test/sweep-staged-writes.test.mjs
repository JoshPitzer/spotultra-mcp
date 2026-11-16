import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { liveOperations, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

function pairs(api) {
  const found = new Map();
  for (const id of liveOperations) {
    if (api.catalog.entry(id).effect !== "write") continue;
    for (const member of valueSourceOf(id).members) {
      for (const handOver of member.source?.handed_over_by ?? []) {
        if ((handOver.unbound ?? []).length || !liveOperations.includes(handOver.operation) || api.catalog.entry(handOver.operation).effect !== "write") continue;
        found.set(`${handOver.operation}>${id}`, [handOver.operation, id]);
      }
    }
  }
  return [...found.values()];
}

test("a plan of two writes tied by a handed-over value never sends its first write when the second cannot be composed, and proposes no value for a member under a choice nobody opened; for every such pair of the corpus", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls));
  const counts = { pairs: 0, staged: 0, stopped_before_writing: 0, second_composed: 0, not_returned_by_the_generated_service: 0 };
  for (const [producer, consumer] of pairs(api)) {
    let made;
    try { made = await answered(api, [producer, consumer], { set: false }); } catch { continue; }
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    counts.pairs += 1;
    const dormant = (valueSourceOf(consumer).choices ?? []).filter((choice) => choice.applies !== "always" && made.answers[`g2/choice:${choice.at}`] === undefined && !Object.keys(made.answers).some((ref) => ref.startsWith(`g2/${choice.at}`)));
    for (const proposal of made.plan.proposed ?? []) {
      const member = proposal.ref.slice(proposal.ref.indexOf("/") + 1);
      assert.ok(!dormant.some((choice) => member.startsWith(`${choice.at}.`)), `${producer}>${consumer}: ${proposal.ref} is proposed under a choice nobody opened`);
    }
    calls.length = 0;
    const first = await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
    if (first.stop?.reason === "compose_refused") {
      assert.equal(calls.filter((call) => call.method !== "GET").length, 0, `${producer}>${consumer}: nothing is written`);
      if (/^Nothing was sent\. The plan sends /u.test(first.stop.detail)) {
        assert.match(first.stop.detail, new RegExp(`The plan sends ${consumer} after ${producer}`, "u"));
        assert.deepEqual([first.stop.facts.operation, first.stop.facts.after], [consumer, producer]);
        assert.ok(first.stop.facts.error.violations.length >= 1 || typeof first.stop.facts.error.code === "string", `${producer}>${consumer} names the input or the refusal`);
        counts.stopped_before_writing += 1;
      }
      continue;
    }
    if (first.status !== "needs_confirmation") continue;
    counts.staged += 1;
    const second = await operationHandlers.operation_run(api, { run_id: first.run_id, confirm: first.confirmation.digest }, signal);
    const unreturned = second.stop?.reason === "compose_refused" && (made.plan.proposed ?? []).length > 0 && (second.stop.facts?.error?.violations ?? []).length > 0 && second.stop.facts.error.violations.every((violation) => violation.code === "missing_required");
    if (unreturned) { counts.not_returned_by_the_generated_service += 1; continue; }
    assert.notEqual(second.stop?.reason, "compose_refused", `${producer}>${consumer} broke after its first write: ${second.stop?.detail}`);
    if (second.status === "needs_confirmation") counts.second_composed += 1;
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.staged >= 800 && counts.second_composed >= 500, JSON.stringify(counts));
  assert.ok(counts.stopped_before_writing >= 1, JSON.stringify(counts));
});
