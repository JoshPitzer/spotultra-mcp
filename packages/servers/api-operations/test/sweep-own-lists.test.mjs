import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { conditionCase, contractOf, liveOperations, shortMember, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { readAs, settledRun } from "./support/runs.mjs";
import { rowsOf } from "./support/plan-groups.mjs";
import { readFileSync } from "node:fs";

const runTexts = JSON.parse(readFileSync(new URL("../config/runs/texts.json", import.meta.url), "utf8"));

const reads = liveOperations.filter((id) => contractOf(id).method === "GET" && (valueSourceOf(id).lists ?? []).length === 1 && valueSourceOf(id).lists[0].conditions.length > 0);
const supplies = new Set(liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.kind === "identity" && member.source?.operation !== undefined).map((member) => member.source.operation)));

test("every read that returns one list offers conditions on its own records, and takes one generated condition of each kind stated as for a set", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const counts = { offered: 0, planned: 0, kinds: {}, no_id: 0, unanswered: 0 };
  for (const id of reads) {
    const list = valueSourceOf(id).lists[0];
    const bare = await operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: {} });
    const offer = rowsOf(bare.read_conditions).find((entry) => entry.ref === "g1/list");
    assert.notEqual(offer, undefined, `${id}: no read_conditions`);
    const shown = bare.lists[offer.list];
    assert.ok(rowsOf(shown?.conditions).length + rowsOf(shown?.child_lists).length > 0, `${id}: the list's conditions are carried`);
    counts.offered += 1;
    if (!supplies.has(id)) counts.no_id += 1;
    const taken = new Set();
    for (const condition of list.conditions) {
      const generated = conditionCase(condition, list.records);
      if (generated === undefined || taken.has(condition.compare)) continue;
      if (condition.compare === "identity" && condition.resource?.gap !== undefined) continue;
      taken.add(condition.compare);
      let made;
      try { made = await answered(api, [id], { set: false, preset: { "g1/list": { set: { where: { [generated.short]: generated.where } } } } }); }
      catch (error) { assert.fail(`${id} ${generated.short}: planning threw ${error.code} ${error.message}`); }
      if (made.refusal !== undefined && (await answered(api, [id], { set: false })).refusal?.message === made.refusal.message) { counts.unanswered += 1; break; }
      assert.equal(made.refusal, undefined, `${id} ${generated.short}: ${made.refusal?.code} ${made.refusal?.message}`);
      assert.equal((made.plan.read_conditions ?? []).length, 0, `${id}: an answered list is no longer offered`);
      counts.planned += 1;
      counts.kinds[condition.compare] = (counts.kinds[condition.compare] ?? 0) + 1;
    }
    await assert.rejects(operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: { "g1/list": { set: { where: { "no such member": "x" } } } } }), (error) => error.code === "answer_form_invalid" && /may name only the conditions under members/u.test(error.message), id);
  }
  assert.ok(counts.offered >= 200, JSON.stringify(counts));
  assert.ok(counts.unanswered <= counts.offered / 20, JSON.stringify(counts));
  assert.ok(counts.no_id >= 40, `${counts.no_id} lists that supply no ID to any operation take conditions`);
  for (const kind of ["value", "fixed_values", "identity", "date", "number"]) assert.ok((counts.kinds[kind] ?? 0) >= 20, JSON.stringify(counts));
  t.diagnostic(JSON.stringify(counts));
});

test("a read goal with a condition returns only the records that meet it through the real executor, says how the condition was read, and stops with what the list holds when none does", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const counts = { selected: 0, absent: 0, empty: 0, first_page: 0 };
  for (const id of reads) {
    const list = valueSourceOf(id).lists[0];
    let plain;
    try { plain = await answered(api, [id], { set: false }); } catch { continue; }
    if (plain.refusal !== undefined || !plain.plan.runnable) continue;
    const whole = await settledRun(api, { goal: plain.goal, answers: plain.answers, max_items: 100 }, signal);
    if (whole.status !== "completed" || !Array.isArray(whole.result?.records) || whole.result.records.length < 2) continue;
    const condition = list.conditions.find((entry) => (entry.compare === "value" && entry.basis === undefined || entry.compare === "fixed_values") && !shortMember(list.records, entry.member).includes("[]") && !shortMember(list.records, entry.member).includes(".") && ["string", "boolean"].includes(typeof whole.result.records[0][shortMember(list.records, entry.member)]) && whole.result.records[0][shortMember(list.records, entry.member)] !== whole.result.records[1][shortMember(list.records, entry.member)]);
    if (condition === undefined) continue;
    const short = shortMember(list.records, condition.member);
    const value = whole.result.records[0][short];
    const run = async (where) => {
      const answers = { ...plain.answers, "g1/list": { set: { where } } };
      const plan = await operationHandlers.operation_plan(api, { goal: plain.goal, answers });
      assert.equal(plan.runnable, true, `${id} ${short}: ${JSON.stringify([plan.questions, plan.blocked]).slice(0, 300)}`);
      return settledRun(api, { goal: plain.goal, answers, max_items: 100 }, signal);
    };
    if (whole.result.first_page_only === true) {
      const partial = await run({ [short]: value });
      assert.deepEqual([partial.status, partial.error?.code], ["stopped", "list_incomplete"], `${id} ${short}: only the first page can be read, so a condition concludes nothing`);
      assert.ok(partial.error.message.includes(runTexts.stop_reasons["first-page-only"]), `${id} ${short}: ${partial.error.message}`);
      counts.first_page += 1;
      continue;
    }
    const some = await run({ [short]: value });
    assert.equal(some.status, "completed", `${id} ${short}: ${JSON.stringify(some.error)}`);
    assert.ok(some.result.total >= 1 && some.result.total < whole.result.total, `${id} ${short}: ${some.result.total} of ${whole.result.total}`);
    assert.equal(some.result.records_read, whole.result.total, id);
    assert.ok(some.result.records.every((record) => String(record[short]).toLowerCase() === String(value).toLowerCase()), `${id} ${short}`);
    assert.equal(readAs(some).length, 1, id);
    assert.match(readAs(some)[0], new RegExp(`^${short.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} `, "u"), id);
    counts.selected += 1;
    const none = await run({ [short]: { absent: true } });
    assert.deepEqual([none.status, none.error], ["completed", undefined], `${id} ${short}: ${JSON.stringify(none.error)}`);
    counts.absent += 1;
    if (typeof value === "string" && condition.compare === "value") {
      const empty = await run({ [short]: "zzyzx nothing has this" });
      assert.deepEqual([empty.status, empty.error, empty.result.total, empty.result.records], ["completed", undefined, 0, []], id);
      assert.equal(empty.result.records_read, whole.result.total, id);
      const note = empty.notes.find((entry) => /satisfy the stated conditions\./u.test(entry));
      assert.match(note, new RegExp(short.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"), `${id}: the note gives what the list holds for the field`);
      assert.doesNotMatch(JSON.stringify(empty.notes), /\bsent\b/iu, `${id}: a read that finds nothing says nothing about sending`);
      assert.equal(empty.outcome, undefined, `${id}: the list was read, as the status says`);
      counts.empty += 1;
    }
  }
  assert.ok(counts.selected >= 60 && counts.empty >= 40, JSON.stringify(counts));
  t.diagnostic(JSON.stringify(counts));
});
