import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { liveOperations, valueSourceOf } from "./support/generate.mjs";
import { rowsOf } from "./support/plan-groups.mjs";

const localForm = "YYYY-MM-DDTHH:mm:ss-without-Z-or-offset-in-the-zone-beside-it";
const local = "2027-12-01T09:00:00";
const zoned = `${local}Z`;
const unzonedOnly = ["fabric/884", "fabric/894"];
const refused = [`${local}+09:00`, "2027-02-31T09:00:00"];
const inputs = liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.form?.named === localForm).map(({ member }) => ({ id, member, ref: `g1/${member}` })));
const planWith = async (id, answers) => operationHandlers.operation_plan(await sharedRuntime(), { goal: { operations: [id] }, answers });

test("a time given in the zone beside it is asked for in that form, taken as given, with a Z only where the operation takes one, and refused with an offset or on a day that does not exist", async () => {
  assert.deepEqual([...new Set(inputs.map(({ id }) => id))].sort(), ["fabric/197", "fabric/209", "fabric/212", "fabric/222", "fabric/224", "fabric/372", "fabric/375", "fabric/417", "fabric/419", "fabric/798", "fabric/816", "fabric/884", "fabric/894"]);
  for (const { id, member, ref } of inputs) {
    const takesZone = !unzonedOnly.includes(id);
    const reply = await planWith(id, {});
    assert.ok(rowsOf(reply.questions).some((question) => question.ref === ref), ref);
    assert.ok(JSON.stringify([reply.questions, reply.forms]).includes(localForm), ref);
    const form = await (await sharedRuntime()).planning.form(id);
    for (const value of takesZone ? [local, zoned] : [local]) {
      assert.deepEqual(form.violations(member, value), []);
      const taken = await planWith(id, { [ref]: { value } });
      assert.equal(rowsOf(taken.questions).some((question) => question.ref === ref), false);
    }
    for (const value of takesZone ? refused : [zoned, ...refused]) await assert.rejects(planWith(id, { [ref]: { value } }), (error) => error.message.includes(value) && error.message.includes(localForm), `${id} ${member} ${value}`);
  }
});
