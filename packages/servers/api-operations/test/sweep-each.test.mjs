import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime } from "./support/corpus.mjs";
import { guid, liveOperations } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

test("every form a question offers for a list of records is accepted: each with one answer for each record, and one record named for a plain list as its single element", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const counts = { questions: 0, each: 0, single: 0 };
  for (const id of liveOperations) {
    const goal = { operations: [id], need: { said: "generated request" } };
    let bare;
    try { bare = await operationHandlers.operation_plan(api, { goal, answers: {} }); } catch { continue; }
    for (const question of bare.questions.filter((entry) => entry.kind === "identity" && entry.answer_forms.each === true)) {
      counts.questions += 1;
      const said = `use ${guid(1)} and ${guid(2)}`;
      for (const each of [[{ id: guid(1) }, { id: guid(2) }], [{ from: "person", said, id: guid(1) }, { from: "person", said, id: guid(2) }]]) {
        let plan;
        try { plan = await operationHandlers.operation_plan(api, { goal, answers: { [question.ref]: { from: "person", said, each } } }); }
        catch (error) { assert.fail(`${question.ref} of ${id}: each as offered is refused: ${error.code} ${error.message.slice(0, 200)}`); }
        const input = plan.inputs.find((entry) => entry.ref === question.ref);
        assert.deepEqual([input.state, input.binding.kind, input.binding.elements.map((element) => element.id)], ["each", "each", [guid(1), guid(2)]], `${question.ref} of ${id}`);
      }
      counts.each += 1;
      if (question.ref.includes("[]")) continue;
      const one = await operationHandlers.operation_plan(api, { goal, answers: { [question.ref]: { from: "person", said: `use ${guid(1)}`, id: guid(1) } } });
      const input = one.inputs.find((entry) => entry.ref === question.ref);
      assert.deepEqual([input.binding.kind, input.binding.elements?.length], ["each", 1], `${question.ref} of ${id}: one record named for a list is one element`);
      counts.single += 1;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.each >= 15 && counts.single >= 5, JSON.stringify(counts));
});
