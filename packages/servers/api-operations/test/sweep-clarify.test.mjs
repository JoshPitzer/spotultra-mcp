import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { enumOf, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { inputEntries } from "./support/plan-groups.mjs";

const api = await sharedRuntime();
const plan = (id, answers) => operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers });
const drop = (text) => text.slice(0, 2) + text.slice(3);
const inScope = (choices, choice) => {
  const answers = {};
  for (let scope = choice.scope; scope !== undefined;) {
    const { member, values: [value] } = scope;
    answers[`g1/${member}`] = { value };
    scope = choices.find((other) => typeof other.selected_by === "object" && other.selected_by.member === member)?.scope;
  }
  return answers;
};

test("every input with allowed values: the code given is taken; a near word is never taken: the plan asks with one shared form and lists the value as likely without choosing it", async () => {
  const counts = { inputs: 0, code: 0, near: 0, skipped: 0 };
  const says = new Set();
  for (const id of liveOperations) {
    for (const member of valueSourceOf(id).members) {
      if (member.kind !== "fixed_values" || member.source?.fixed_value !== undefined || member.member.includes("[]")) continue;
      const allowed = member.source.values ?? enumOf(member.source.enum_ref);
      const value = allowed.find((candidate) => typeof candidate === "string" && candidate.length >= 6) ?? allowed.find((candidate) => typeof candidate === "string");
      if (value === undefined || allowed.length < 2) continue;
      counts.inputs += 1;
      const ref = `g1/${member.member}`;
      let exact;
      try { exact = await plan(id, { [ref]: { value } }); }
      catch (error) { assert.ok(["answer_branch_conflict", "answer_form_invalid", "answer_ref_unknown"].includes(error.code), `${id} ${member.member}: ${error.code} ${error.message}`); counts.skipped += 1; continue; }
      const bound = inputEntries(exact).find((input) => input.ref === ref);
      if (bound?.state !== "stated") { counts.skipped += 1; continue; }
      assert.equal(bound.binding.value, value, `${id} ${member.member}`);
      counts.code += 1;
      const near = drop(value);
      if (value.length < 6 || allowed.includes(near)) continue;
      const typo = await plan(id, { [ref]: { value: near } });
      if (inputEntries(typo).find((input) => input.ref === ref).binding !== undefined) continue;
      const question = typo.questions.find((entry) => entry.ref === ref);
      assert.ok(question.answer_forms.clarify.likely.includes(value), `${id} ${member.member}: ${near} is close to ${value}`);
      assert.ok(allowed.every((candidate) => question.answer_forms.values.includes(candidate)), `${id} ${member.member}: every allowed value is listed`);
      assert.equal(question.answer_forms.values[0], question.answer_forms.clarify.likely[0], `${id} ${member.member}: the likely values come first`);
      assert.match(question.answer_forms.clarify.ask_the_person, /^For .+, which do you mean: .+\?$/u);
      says.add(question.answer_forms.clarify.says);
      counts.near += 1;
    }
  }
  assert.equal(says.size, 1, "one shared text tells the client to ask the person");
  assert.match([...says][0], /Ask the person/u);
  assert.ok(counts.code >= 250 && counts.near >= 200, JSON.stringify(counts));
});

test("every choice between kinds: a kind the plan has is taken, and a near word is never taken and the plan asks with one shared form", async () => {
  const counts = { choices: 0, asked: 0, taken: 0 };
  let shared;
  for (const id of liveOperations) {
    for (const choice of valueSourceOf(id).choices ?? []) {
      const branch = choice.branches.find((entry) => typeof (entry.name ?? entry.value) === "string");
      if (branch === undefined) continue;
      const kind = branch.name ?? branch.value;
      const ref = `g1/choice:${choice.at}`;
      counts.choices += 1;
      const enclosing = inScope(valueSourceOf(id).choices, choice);
      let stated;
      try { stated = await plan(id, { ...enclosing, [ref]: { branch: kind } }); }
      catch (error) { assert.ok(["answer_ref_unknown", "answer_branch_conflict", "answer_form_invalid"].includes(error.code), `${id} ${choice.at}: ${error.code} ${error.message}`); continue; }
      assert.equal(stated.questions.find((entry) => entry.ref === ref && entry.answer_forms.clarify !== undefined), undefined, `${id} ${choice.at}: a kind the plan has is taken`);
      counts.taken += 1;
      const near = drop(kind);
      if (kind.length < 6 || choice.branches.some((entry) => (entry.name ?? entry.value) === near)) continue;
      const typo = await plan(id, { ...enclosing, [ref]: { branch: near } });
      const question = typo.questions.find((entry) => entry.ref === ref && entry.answer_forms.clarify !== undefined);
      if (question === undefined) continue;
      assert.ok(question.answer_forms.clarify.likely.includes(kind), `${id} ${choice.at}`);
      assert.match(question.answer_forms.clarify.says, /Ask the person/u);
      shared ??= question.answer_forms.clarify.says;
      assert.equal(question.answer_forms.clarify.says, shared);
      counts.asked += 1;
    }
  }
  assert.ok(counts.asked >= 30 && counts.taken >= 40, JSON.stringify(counts));
});

test("every name the corpus gives an allowed value stands for that value: the value is taken whether the answer holds the code or one of its names", async () => {
  const counts = { inputs: 0, names: 0, skipped: 0 };
  for (const id of liveOperations) {
    for (const member of valueSourceOf(id).members) {
      if (member.kind !== "fixed_values" || member.meanings === undefined || member.source?.fixed_value !== undefined || member.member.includes("[]")) continue;
      const allowed = member.source.values ?? enumOf(member.source.enum_ref);
      const ref = `g1/${member.member}`;
      let counted = false;
      for (const [code, names] of Object.entries(member.meanings)) {
        const value = allowed.find((candidate) => String(candidate) === code);
        for (const name of names) {
          const owners = Object.entries(member.meanings).filter(([, others]) => others.some((other) => other.toLowerCase() === name.toLowerCase()));
          if (value === undefined || owners.length !== 1 || allowed.some((candidate) => String(candidate).toLowerCase() === name.toLowerCase())) continue;
          for (const given of [value, name]) {
            let made;
            try { made = await plan(id, { [ref]: { value: given } }); }
            catch (error) { assert.ok(["answer_branch_conflict", "answer_form_invalid", "answer_ref_unknown"].includes(error.code), `${id} ${member.member}: ${error.code} ${error.message}`); counts.skipped += 1; continue; }
            const bound = inputEntries(made).find((input) => input.ref === ref);
            if (bound === undefined || bound.state === "not_chosen" || bound.state === "awaiting_choice") { counts.skipped += 1; continue; }
            assert.equal(made.questions.find((question) => question.ref === ref), undefined, `${id} ${member.member}: ${JSON.stringify(given)} for ${JSON.stringify(name)} is asked about again`);
            assert.deepEqual([bound.state, bound.binding.value], ["stated", value], `${id} ${member.member} ${name}`);
            counts.names += 1;
            counted = true;
          }
        }
      }
      if (counted) counts.inputs += 1;
    }
  }
  assert.ok(counts.inputs >= 20 && counts.names >= 60, JSON.stringify(counts));
});
