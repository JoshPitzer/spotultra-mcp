import assert from "node:assert/strict";
import test from "node:test";
import { corpusRuntime, corpusSweep } from "./support/corpus.mjs";
import { liveOperations, valueSourceOf } from "./support/generate.mjs";
import { inputOf, planOf } from "./support/plan-groups.mjs";
import { fakeService } from "./support/service.mjs";

function producerOf(member) {
  if (member.kind === "runtime") return member.source.produced_by;
  if (member.kind !== "identity") return undefined;
  return (member.source.handed_over_by ?? []).find((entry) => (entry.unbound ?? []).length === 0 && (member.many !== undefined || !entry.returns.includes("[]")) && liveOperations.includes(entry.operation))?.operation;
}

function branchesOf(id, member) {
  return Object.fromEntries((valueSourceOf(id).choices ?? []).flatMap(({ at, branches }) => branches.filter((branch) => branch.members.includes(member)).slice(0, 1).map((branch) => [`g3/choice:${at}`, { branch: branch.name ?? branch.value }])));
}

test("every required ID and handle two earlier steps return is a question naming both, and takes the step answered", corpusSweep, async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const counts = { identity: 0, runtime: 0 };
  for (const id of liveOperations) for (const member of valueSourceOf(id).members.filter((entry) => entry.required)) {
    const producer = producerOf(member);
    if (producer === undefined) continue;
    const goal = { operations: [producer, producer, id] };
    const ref = `g3/${member.member}`;
    const label = `${producer} -> ${id} ${member.member}`;
    const answers = branchesOf(id, member.member);
    const asked = await planOf(api, { goal, answers });
    const question = asked.questions.find((entry) => entry.ref === ref);
    assert.deepEqual(question?.answer_forms.returned?.map((entry) => entry.step), ["g1", "g2"], label);
    assert.match(question.note, /g1, g2/u, label);
    assert.ok(!asked.blocked.some((entry) => entry.ref === ref), label);
    const settled = await planOf(api, { goal, answers: { ...answers, [ref]: { returned: question.answer_forms.returned[1] } } });
    assert.deepEqual([inputOf(settled, ref).state, inputOf(settled, ref).binding.step], ["supplied_by_step", "g2"], label);
    counts[member.kind] += 1;
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.identity >= 1500 && counts.runtime >= 10, JSON.stringify(counts));
});
