import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime } from "./support/corpus.mjs";
import { guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

test("an input for which the corpus lists the forms it takes refuses, when the plan is made, a value that is none of them, and takes each form; for every such input", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const inputs = liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.accepts !== undefined).map((member) => ({ id, member })));
  assert.ok(inputs.length >= 12, `${inputs.length} inputs list the forms they take`);
  const samples = { "user-principal-name": "kelly.smith@example.com", "microsoft-entra-object-id": guid(4) };
  for (const { id, member } of inputs) {
    const goal = { operations: [id], need: { said: "generated request" } };
    const ref = `g1/${member.member}`;
    for (const name of ["Sales Team", "kelly smith", "sales-team"]) {
      await assert.rejects(operationHandlers.operation_plan(api, { goal, answers: { [ref]: { from: "person", said: `give it to ${name}`, value: name } } }), (error) => {
        assert.equal(error.code, "answer_form_invalid", `${id} ${name}: ${error.message}`);
        for (const form of member.accepts) assert.ok(error.message.includes(form.form) && (form.when === undefined || error.message.includes(form.when)), `${id}: ${error.message}`);
        return true;
      });
    }
    for (const form of member.accepts) {
      const value = samples[form.form];
      assert.notEqual(value, undefined, `${id}: a sample for ${form.form}`);
      const plan = await operationHandlers.operation_plan(api, { goal, answers: { [ref]: { from: "person", said: `give it to ${value}`, value } } });
      assert.equal(plan.inputs.find((input) => input.ref === ref).state, "stated", `${id} ${form.form}`);
    }
  }
  t.diagnostic(`${inputs.length} inputs`);
});
