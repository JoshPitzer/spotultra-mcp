import assert from "node:assert/strict";
import test from "node:test";
import { corpusRuntime, corpusSweep, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { liveOperations, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { settledRun, writeRows } from "./support/runs.mjs";
import { planOf } from "./support/plan-groups.mjs";
import { readFile } from "node:fs/promises";

const runTexts = JSON.parse(await readFile(new URL("../config/runs/texts.json", import.meta.url), "utf8"));
const missingRequired = runTexts.compose_violations.missing_required.at(-1);
const uncomposable = runTexts.later_write_refused[2];

function sentAs(url) {
  const path = decodeURIComponent(new URL(url).pathname);
  return new RegExp(`^${path.split(/\{g\d+\.[^}]+\}/u).map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("[^/]+")}$`, "u");
}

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

test("a plan of two writes tied by a handed-over value never sends its first write when the second cannot be composed, and proposes no value for a member under a choice nobody opened; for every such pair of the corpus", corpusSweep, async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls, { settle: true }));
  const counts = { pairs: 0, staged: 0, sealed: 0, shown_as_sent: 0, stopped_before_writing: 0, second_composed: 0, offered: 0, asked_for_more: 0, not_returned_by_the_generated_service: 0 };
  for (const [producer, consumer] of pairs(api)) {
    let made;
    try { made = await answered(api, [producer, consumer], { set: false }); } catch { continue; }
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    counts.pairs += 1;
    const { proposed, optional } = await planOf(api, { goal: made.goal, answers: made.answers });
    const offered = optional.filter((entry) => entry.returned !== undefined);
    counts.offered += offered.length;
    const dormant = (valueSourceOf(consumer).choices ?? []).filter((choice) => choice.applies !== "always" && made.answers[`g2/choice:${choice.at}`] === undefined && !Object.keys(made.answers).some((ref) => ref.startsWith(`g2/${choice.at}`)));
    for (const proposal of [...proposed, ...offered]) {
      const member = proposal.ref.slice(proposal.ref.indexOf("/") + 1);
      assert.ok(!dormant.some((choice) => member.startsWith(`${choice.at}.`)), `${producer}>${consumer}: ${proposal.ref} is proposed under a choice nobody opened`);
    }
    calls.length = 0;
    const answers = { ...made.answers, ...Object.fromEntries(offered.map((entry) => [entry.ref, { returned: entry.returned[0] }])) };
    const first = await settledRun(api, { goal: made.goal, answers }, signal).catch((error) => { if (error.code === "plan_not_runnable") return undefined; throw error; });
    if (first === undefined) { assert.equal(calls.filter((call) => call.method !== "GET").length, 0, `${producer}>${consumer}: nothing is written`); counts.asked_for_more += 1; continue; }
    if (first.error?.code === "compose_refused") {
      assert.equal(calls.filter((call) => call.method !== "GET").length, 0, `${producer}>${consumer}: nothing is written`);
      if (/^Nothing was sent\. The plan sends /u.test(first.error.message)) {
        assert.match(first.error.message, new RegExp(`The plan sends ${consumer} after ${producer}`, "u"));
        assert.ok(first.error.message.includes(`${uncomposable}: `) && first.error.message.split(`${uncomposable}: `)[1].trim().length > 0, `${producer}>${consumer} names the input or the refusal`);
        counts.stopped_before_writing += 1;
      }
      continue;
    }
    if (first.status !== "needs_confirmation") continue;
    counts.staged += 1;
    const approved = writeRows(first);
    if (approved.length > 1) counts.sealed += 1;
    calls.length = 0;
    const second = await settledRun(api, { run_id: first.run_id, confirm: first.confirmation.digest }, signal);
    const sent = calls.filter((call) => call.method !== "GET");
    if (approved.length > 1 && sent.length === approved.length) {
      for (const [index, row] of approved.entries()) assert.match(decodeURIComponent(sent[index].path), sentAs(row.url), `${producer}>${consumer}: the request sent is the one shown`);
      counts.shown_as_sent += 1;
    }
    const unreturned = second.error?.code === "compose_refused" && proposed.length + offered.length > 0 && second.error.message.includes(missingRequired);
    if (unreturned) { counts.not_returned_by_the_generated_service += 1; continue; }
    assert.notEqual(second.error?.code, "compose_refused", `${producer}>${consumer} broke after its first write: ${second.error?.message}`);
    if (second.status === "needs_confirmation") counts.second_composed += 1;
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.staged >= 800 && counts.sealed >= 1000 && counts.shown_as_sent >= 200 && counts.second_composed >= 300, JSON.stringify(counts));
  assert.ok(counts.offered >= 1, JSON.stringify(counts));
});
