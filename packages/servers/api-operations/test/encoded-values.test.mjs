import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime } from "./support/corpus.mjs";
import { answered, descriptorFor } from "./support/driver.mjs";
import { planOf, writtenListEntries } from "./support/plan-groups.mjs";
import { liveOperations, sample, setDotted, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { expandedForm } from "./support/form-replies.mjs";
import { refusedRef } from "./support/refusals.mjs";

const marker = "[].";
const plain = JSON.stringify({ name: "a value written as text" });
const encodedText = Buffer.from(plain, "utf8").toString("base64");

function encodedRows() {
  return liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.encoded !== undefined && member.member.includes(marker) && member.encoded.when.member.includes(marker)).map((member) => {
    const list = member.member.slice(0, member.member.indexOf(marker));
    return { id, ref: `g1/${list}`, member: member.member.slice(list.length + marker.length), governing: member.encoded.when.member.slice(list.length + marker.length), value: member.encoded.when.values[0], as: member.encoded.as };
  }));
}

test("typed text for a row member the corpus declares as encoded is refused by the plan when it is not in that encoding and accepted when it is, for every such list member", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  const counts = { members: 0, refused: 0, accepted: 0 };
  for (const entry of encodedRows()) {
    const bare = await planOf(api, { goal: { operations: [entry.id] }, answers: {} });
    const list = writtenListEntries(bare).find((offered) => offered.ref === entry.ref);
    if (list === undefined) continue;
    const form = expandedForm(await operationHandlers.operation_form(api, { id: entry.id }));
    const element = {};
    for (const member of list.members) {
      const found = descriptorFor(form, `${entry.ref.slice("g1/".length)}[].${member}`);
      if (found === undefined || member.includes("[]") || member === entry.member || member === entry.governing) continue;
      const value = sample(found.descriptor, member.split(".").at(-1));
      if (value !== null && typeof value !== "object") setDotted(element, member, value);
    }
    const row = (payload) => ({ ...element, [entry.governing]: entry.value, [entry.member]: payload });
    const attempt = async (payload) => {
      try { const made = await answered(api, [entry.id], { set: false, preset: { [entry.ref]: { each: [row(payload)] } } }); return made.refusal ?? made; }
      catch (error) { return error; }
    };
    counts.members += 1;
    const refused = await attempt(plain);
    assert.equal(refused.code, "answers_refused", `${entry.id} ${entry.ref}: ${JSON.stringify(refused.message ?? refused.plan?.runnable)}`);
    assert.ok(refused.message.includes(entry.as) && refused.message.includes("file"), `${entry.id}: ${refused.message}`);
    assert.equal(refusedRef(refused), `${entry.ref}[].${entry.member}`, entry.id);
    counts.refused += 1;
    const given = await attempt(encodedText);
    assert.ok(given.code === undefined || !String(given.message).includes(entry.as), `${entry.id} ${entry.ref}: text in the encoding is not refused for its encoding: ${given.message}`);
    counts.accepted += 1;
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.refused >= 20 && counts.refused === counts.members, JSON.stringify(counts));
});
