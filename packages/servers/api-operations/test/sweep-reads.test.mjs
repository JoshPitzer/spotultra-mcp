import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { allLists, consumersOf, shortMember, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const lists = allLists();
const isWrite = (api, id) => api.catalog.entry(id).effect === "write";

async function started(api, consumer, where) {
  const ref = `g1/${consumer.member}`;
  const said = `every one whose ${JSON.stringify(where)}`;
  let made;
  try { made = await answered(api, [consumer.operation], { preset: { [ref]: { from: "person", said, set: where === undefined ? "all" : { where } } } }); }
  catch (error) { return { made: { refusal: error, plan: { runnable: false } } }; }
  if (made.refusal !== undefined || !made.plan.runnable) return { made };
  return { made, run: await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal), ref };
}

function childCases(size) {
  const found = [];
  for (const { operation, list } of lists) {
    for (const condition of list.conditions) {
      if (condition.compare !== "child_list" || condition.child.context.length !== size) continue;
      const child = (valueSourceOf(condition.child.operation).lists ?? []).find((entry) => entry.records === condition.child.records);
      const inner = child?.conditions.find((entry) => entry.compare === "value" && entry.basis === undefined && !shortMember(child.records, entry.member).includes("[]") && !shortMember(child.records, entry.member).includes("."));
      if (inner === undefined) continue;
      for (const consumer of consumersOf(operation, list.records)) found.push({ operation, consumer, child: condition.child, inner: shortMember(child.records, inner.member) });
    }
  }
  return found;
}

for (const size of [1, 2, 3]) {
  test(`a condition on a child list bound by ${size} input${size === 1 ? "" : "s"} reads the child list once for each parent, with the parent's own values, through the real executor`, async (t) => {
    const calls = [];
    const api = await corpusRuntime(t, fakeService(calls));
    let proven = 0;
    const tried = [];
    for (const entry of childCases(size).filter((candidate) => isWrite(api, candidate.consumer.operation))) {
      if (proven >= 3) break;
      calls.length = 0;
      const { run } = await started(api, entry.consumer, { [entry.child.operation]: { where: { [entry.inner]: `${entry.inner} 1` } } });
      tried.push(`${entry.operation} -> ${entry.child.operation}: ${run?.status ?? "not runnable"} ${run?.stop?.reason ?? ""}`);
      if (run?.status !== "needs_confirmation") continue;
      const step = run.steps.find((candidate) => candidate.role === "child_list" && candidate.operation === entry.child.operation);
      const reads = calls.filter((call) => call.id === entry.child.operation);
      assert.equal(step.reads, 2, tried.at(-1));
      assert.equal(step.parents_read, 2);
      assert.equal(step.parents_matched, 2);
      assert.equal(reads.length, 2);
      assert.equal(new Set(reads.map((call) => call.path)).size, 2, `each parent's own child list is read: ${reads.map((call) => call.path)}`);
      assert.equal(run.confirmation.set.count, 2);
      assert.match(run.confirmation.set.conditions_read_as[0], /^at least one record of /u);
      proven += 1;
    }
    assert.ok(proven >= 1, `no child list bound by ${size} inputs could be run: ${tried.slice(0, 8).join("; ")}`);
  });
}

const paged = (kind) => lists.filter(({ list }) => list.paging.by === kind).flatMap(({ operation, list }) => consumersOf(operation, list.records).map((consumer) => ({ operation, consumer })));

for (const [kind, pages, expected] of [["continuation", true, 4], ["none", false, 2], ["offset", false, 2]]) {
  test(`a set over a list paged by ${kind} is read to its end through the real executor and selects every record`, async (t) => {
    const calls = [];
    const api = await corpusRuntime(t, fakeService(calls, { pages }));
    let proven = 0;
    const tried = [];
    for (const entry of paged(kind).filter((candidate) => isWrite(api, candidate.consumer.operation))) {
      if (proven >= 5) break;
      calls.length = 0;
      const { run, ref } = await started(api, entry.consumer);
      tried.push(`${entry.operation}: ${run?.status ?? "not runnable"} ${run?.stop?.reason ?? ""}`);
      if (run?.status !== "needs_confirmation") continue;
      const step = run.steps.find((candidate) => candidate.step === ref);
      assert.equal(step.list_complete, true, tried.at(-1));
      assert.equal(step.selected, expected, `${tried.at(-1)}: ${calls.filter((call) => call.id === entry.operation).length} reads`);
      assert.equal(run.confirmation.set.count, expected);
      proven += 1;
    }
    assert.ok(proven >= 1, `no list paged by ${kind} could be run: ${tried.slice(0, 8).join("; ")}`);
  });
}

test("a list that can be read only to its first page never fills a set: the plan refuses the set or the run asks", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const firstPage = paged("first-page-only");
  assert.ok(firstPage.length >= 1);
  for (const entry of firstPage) {
    const { made, run } = await started(api, entry.consumer);
    const refused = made.refusal?.code === "answer_form_invalid" || made.plan.runnable === false || run?.status !== "needs_confirmation";
    assert.ok(refused, `${entry.operation} filled a set from a first page: ${run?.status}`);
  }
});
