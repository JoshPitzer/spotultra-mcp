import assert from "node:assert/strict";
import test from "node:test";
import { compilePlanningForm } from "../dist/src/composition/planning-form.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { planOf } from "./support/plan-groups.mjs";
import { refusedRef } from "./support/refusals.mjs";

const list = "body:rows";
const cell = { type: "object", members: [{ name: "name", type: "string", required: true, max_length: 2 }, { name: "tags", type: "array", required: false, items: { type: "integer", minimum: 3 } }] };
const formWith = (descriptor) => compilePlanningForm({ slots: [{ key: list, descriptor }] }, undefined);
const found = (descriptor, value) => formWith(descriptor).violations(list, value).map(({ code, bound, at, expected }) => [code, bound, at, expected]);

test("a refused value is described where it stands, with the type and the bound of that place", () => {
  const texts = { type: "array", min_items: 1, items: { type: "string", max_length: 2 } };
  assert.deepEqual(found(texts, "a"), [["wrong_type", undefined, undefined, "array"]]);
  assert.deepEqual(found(texts, []), [["constraint_violated", "min_items", undefined, "1"]]);
  assert.deepEqual(found(texts, ["a", { a: "b" }, "abc"]), [["wrong_type", undefined, "[1]", "string"], ["constraint_violated", "max_length", "[2]", "2"]]);
  assert.deepEqual(found({ type: "array", items: { type: "array", items: { type: "integer" } } }, [[1], [2, "3"]]), [["wrong_type", undefined, "[1][1]", "integer"]]);
  assert.deepEqual(found({ type: "array", items: cell }, [{ name: "ab", tags: [3, 1] }, { tags: 5, other: 1 }]), [
    ["constraint_violated", "minimum", "[0].tags[1]", "3"], ["missing_required", undefined, "[1].name", "string"],
    ["wrong_type", undefined, "[1].tags", "array"], ["unknown_member", undefined, "[1].other", "name, tags"],
  ]);
  assert.deepEqual(found(cell, { name: 5 }), [["wrong_type", undefined, ".name", "string"]]);
});

test("a wrong element of every list input is refused with its place, not as a wrong list", async (t) => {
  const api = await sharedRuntime();
  let checked = 0;
  for (const id of liveOperations) {
    const form = await api.planning.form(id);
    for (const { member } of valueSourceOf(id).members) {
      if (!member.startsWith("body:") || member.includes("[]") || !form.takesArray(member)) continue;
      const elements = form.violations(member, [null]).filter((violation) => violation.code === "wrong_type");
      for (const violation of elements) {
        assert.equal(violation.at, "[0]", `${id} ${member}`);
        assert.notEqual(violation.expected, undefined, `${id} ${member}`);
        checked += 1;
      }
    }
  }
  t.diagnostic(String(checked));
  assert.ok(checked > 0);
});

const oneRef = (question) => question.answer_forms.one_of?.length === 1;

test("a part of the body that lacks one member asks for that member itself, for every such part", async (t) => {
  const api = await sharedRuntime();
  const seen = { asked: 0, bound: 0, refused: 0, waiting: 0 };
  for (const id of liveOperations) {
    const form = await api.planning.form(id);
    const members = valueSourceOf(id).members;
    const inPart = (part) => members.filter((entry) => entry.member.startsWith(part) && !entry.member.includes("[]"));
    for (const { address, always } of form.required_groups) {
      const own = members.filter((entry) => entry.member === address || entry.member.startsWith(`${address}.`) || entry.member.startsWith(`${address}[`));
      const part = address.slice(0, address.lastIndexOf(".") + 1);
      if (always || own.length !== 1 || own[0].required || own[0].member !== address || address.includes("[]") || !part.length) continue;
      for (const sibling of inPart(part).filter((entry) => entry.member !== address)) {
        const answer = sibling.kind === "identity" ? { id: guid(1) } : { value: form.standIn(sibling.member) };
        let plan;
        try { plan = await planOf(api, { goal: { operations: [id] }, answers: { [`g1/${sibling.member}`]: answer } }); }
        catch { seen.refused += 1; continue; }
        assert.ok(!plan.questions.some(oneRef), `${id} ${address}`);
        if (plan.inputs.some((entry) => entry.ref === `g1/${sibling.member}` && entry.state === "awaiting_choice")) { seen.waiting += 1; continue; }
        const ref = `g1/${address}`;
        const input = plan.inputs.filter((entry) => entry.ref === ref);
        assert.equal(input.length, 1, `${id} ${address}`);
        const asked = plan.questions.filter((question) => question.ref === ref);
        if (input[0].state === "unresolved") { assert.equal(asked.length, 1, `${id} ${address}`); seen.asked += 1; }
        else seen.bound += 1;
        assert.ok(!plan.optional.some((entry) => entry.ref === ref), `${id} ${address}`);
      }
    }
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.asked > 0, JSON.stringify(seen));
});

test("a value the request cannot carry is refused with the ref of its input", async (t) => {
  const api = await sharedRuntime();
  let named = 0;
  for (const id of liveOperations) {
    const members = valueSourceOf(id).members;
    const open = members.filter((entry) => entry.required);
    const target = open.find((entry) => entry.member.startsWith("path_parameters:") && entry.kind === "person");
    if (target === undefined) continue;
    const form = await api.planning.form(id);
    if (form.violations(target.member, "..").length > 0) continue;
    const answers = Object.fromEntries(open.filter((entry) => entry.kind !== "from_inputs").map((entry) => [`g1/${entry.member}`, entry.kind === "identity" ? { id: guid(1) } : { value: entry === target ? ".." : form.standIn(entry.member) }]));
    try { await planOf(api, { goal: { operations: [id] }, answers }); }
    catch (error) { if (refusedRef(error) === `g1/${target.member}`) named += 1; else assert.notEqual(refusedRef(error), "g1", `${id}: ${error.message}`); }
  }
  t.diagnostic(String(named));
  assert.ok(named > 0);
});
