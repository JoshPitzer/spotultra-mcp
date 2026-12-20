import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime } from "./support/corpus.mjs";
import { answered, descriptorFor } from "./support/driver.mjs";
import { planOf, writtenListEntries } from "./support/plan-groups.mjs";
import { contractOf, liveOperations, sample, setDotted, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { expandedForm } from "./support/form-replies.mjs";

const writes = liveOperations.filter((id) => contractOf(id).method !== "GET" && valueSourceOf(id).members.some((member) => member.member.startsWith("body:") && member.member.includes("[].")));

test("a value written into a row of a body list is checked when the plan is built: a row member that takes text and is given an object is refused by the plan or asked about again, never left runnable, and the run finds no value of the wrong type in rows the plan accepted, for every such list", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  const counts = { lists: 0, refused: 0, asked: 0, composed: 0 };
  for (const id of writes) {
    const bare = await planOf(api, { goal: { operations: [id] }, answers: {} });
    const offered = writtenListEntries(bare);
    if (offered.length === 0) continue;
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    for (const list of offered) {
      const address = list.ref.slice("g1/".length);
      const element = {};
      const texts = [];
      for (const member of list.members) {
        const found = descriptorFor(form, `${address}[].${member}`);
        if (found === undefined || (list.files ?? []).includes(member) || member.includes("[]")) continue;
        const value = sample(found.descriptor, member.split(".").at(-1));
        if (value === null || typeof value === "object") continue;
        setDotted(element, member, value);
        if (found.descriptor.type === "string" && !member.includes(".")) texts.push(member);
      }
      if (texts.length === 0) continue;
      let good;
      try { good = await answered(api, [id], { set: false, preset: { [list.ref]: { each: [element] } } }); }
      catch { continue; }
      if (good.refusal !== undefined) continue;
      counts.lists += 1;
      for (const text of texts) {
        const wrapped = { ...element, [text]: { value: element[text] } };
        let plan;
        try { plan = await planOf(api, { goal: good.goal, answers: { ...good.answers, [list.ref]: { each: [wrapped] } } }); }
        catch (error) {
          assert.equal(error.code, "answer_form_invalid", `${id} ${list.ref}.${text}: ${error.code} ${error.message}`);
          counts.refused += 1;
          continue;
        }
        assert.equal(plan.runnable, false, `${id} ${list.ref}.${text}: an object where text is taken never leaves the plan runnable`);
        counts.asked += 1;
      }
      if (!good.plan.runnable || list.members.some((member) => !Object.hasOwn(element, member.split(".")[0]))) continue;
      const run = await operationHandlers.operation_run(api, { goal: good.goal, answers: good.answers }, new AbortController().signal);
      assert.ok(run.error?.code !== "compose_refused" || !run.error.message.includes("wrong type"), `${id} ${list.ref}: ${run.error?.message}`);
      counts.composed += 1;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.lists >= 20 && counts.refused >= counts.lists, JSON.stringify(counts));
});
