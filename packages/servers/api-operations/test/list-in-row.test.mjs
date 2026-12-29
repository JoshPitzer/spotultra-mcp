import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime } from "./support/corpus.mjs";
import { descriptorFor } from "./support/driver.mjs";
import { liveOperations, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { expandedForm } from "./support/form-replies.mjs";
import { rowsOf } from "./support/plan-groups.mjs";
import texts from "../config/planning/texts.json" with { type: "json" };

test("a required input that takes a list of records inside each element of a list is blocked by the plan, which names the direct tool, and no other input is blocked for that reason", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  const shaped = [];
  const blocked = [];
  for (const id of liveOperations) {
    const members = valueSourceOf(id).members.filter((member) => member.kind === "identity" && member.required && member.member.includes("[]."));
    if (members.length === 0) continue;
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    for (const member of members) if (descriptorFor(form, member.member)?.descriptor?.type === "array") shaped.push(`g1/${member.member}`);
    let plan;
    try { plan = await operationHandlers.operation_plan(api, { goal: { operations: [id] } }); } catch { continue; }
    for (const row of rowsOf(plan.blocked, "ref")) if (row.reason === texts.blocked_list_in_row) { blocked.push(row.ref); assert.equal(plan.runnable, false, id); }
  }
  assert.ok(shaped.length >= 1, String(shaped.length));
  assert.deepEqual(blocked.sort(), shaped.sort());
  assert.match(texts.blocked_list_in_row, /operation_call/u);
});
