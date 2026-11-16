import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, enumOf, liveOperations, shortMember, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const plain = (records, member) => { const short = shortMember(records, member); return !short.includes("[]") && !short.includes("."); };

function cases() {
  const found = [];
  const seen = new Set();
  for (const id of liveOperations) {
    for (const member of valueSourceOf(id).members) {
      const source = member.source;
      if (member.kind !== "identity" || source?.operation === undefined || member.many !== undefined || !member.required) continue;
      const list = (valueSourceOf(source.operation).lists ?? []).find((entry) => entry.records === source.records);
      const known = new Set([...source.match_on, ...(source.select_by ?? []).map((entry) => entry.member)]);
      for (const condition of list?.conditions ?? []) {
        if (!["date", "number", "fixed_values"].includes(condition.compare) || condition.basis !== undefined || !plain(source.records, condition.member) || known.has(condition.member)) continue;
        const key = `${source.operation} ${condition.member}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ id, member, source, condition, short: shortMember(source.records, condition.member) });
      }
    }
  }
  return found;
}

test("one record is named with match by a date, a number or an allowed value of its list, compared as a condition compares it; several that fit stop with candidates and nothing is picked", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls));
  const counts = { date: 0, number: 0, fixed_values: 0, candidates: 0, offered: 0, skipped: 0 };
  for (const entry of cases()) {
    const ref = `g1/${entry.member.member}`;
    const compare = entry.condition.compare;
    const stated = compare === "date" ? "2026-01-01" : compare === "number" ? 1 : (entry.condition.values ?? enumOf(entry.condition.enum_ref))[0];
    if (typeof stated === "boolean") continue;
    const said = `the one with ${String(stated)}`;
    const bare = await operationHandlers.operation_plan(api, { goal: { operations: [entry.id], need: { said: "generated" } }, answers: {} });
    const question = bare.questions.find((candidate) => candidate.ref === ref);
    if (question !== undefined) {
      assert.ok(question.answer_forms.match_also?.[compare]?.includes(entry.short), `${entry.id} ${entry.short}: the question offers it under match_also`);
      counts.offered += 1;
    }
    let made;
    try { made = await answered(api, [entry.id], { set: false, preset: { [ref]: { from: "person", said, match: { [entry.short]: stated } } } }); }
    catch (error) { assert.fail(`${entry.id} ${entry.short}: planning threw ${error.code} ${error.message}`); }
    if (made.refusal !== undefined || !made.plan.runnable) { counts.skipped += 1; continue; }
    calls.length = 0;
    const run = await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
    const listed = calls.some((call) => call.id === entry.source.operation);
    if (!listed) { counts.skipped += 1; continue; }
    const asked = run.questions?.find((candidate) => candidate.ref === ref);
    if (compare === "fixed_values") {
      if (asked === undefined) { counts.skipped += 1; continue; }
      assert.ok(asked.facts.candidate_count >= 2, `${entry.id} ${entry.short}: several records hold the value, so the run asks`);
      counts.candidates += 1;
      counts.fixed_values += 1;
      continue;
    }
    if (asked !== undefined) {
      const held = await operationHandlers.operation_run(api, { run_id: run.run_id, read: { step: ref } }, signal);
      const values = (held.records ?? []).map((record) => record?.[entry.short]);
      const generated = compare === "date" ? values.filter((value) => typeof value === "string" && value.startsWith("2026-01-01")) : values.filter((value) => value === 1);
      if (generated.length !== 1) { counts.skipped += 1; continue; }
    }
    assert.equal(asked, undefined, `${entry.id} ${entry.short}: exactly one record has ${String(stated)}: ${JSON.stringify(asked?.ask)}`);
    assert.ok(["needs_confirmation", "completed", "stopped", "failed", "needs_answer"].includes(run.status), entry.id);
    const selected = run.steps.find((step) => step.step === ref);
    assert.equal(selected?.selected, 1, `${entry.id} ${entry.short}: ${JSON.stringify(selected)} ${JSON.stringify(run.stop)}`);
    counts[compare] += 1;
    const none = { ...made.answers, [ref]: { from: "person", said: "the one with nothing like it", match: { [entry.short]: compare === "date" ? "1999-12-31" : 987654 } } };
    const missing = await operationHandlers.operation_plan(api, { goal: made.goal, answers: none });
    const absent = await operationHandlers.operation_run(api, { plan_sha256: missing.plan_sha256, goal: made.goal, answers: none }, signal);
    assert.equal(absent.status, "needs_answer", `${entry.id} ${entry.short}: no record has it`);
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.date >= 20 && counts.number >= 5 && counts.fixed_values >= 10 && counts.offered >= 60, JSON.stringify(counts));
});
