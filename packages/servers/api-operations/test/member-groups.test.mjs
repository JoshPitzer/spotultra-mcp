import assert from "node:assert/strict";
import test from "node:test";
import { contractsConfig } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { optionalOf, planOf, questionsOf, rowsOf } from "./support/plan-groups.mjs";

const { exactly_one: exactly, at_most_one: atMost } = contractsConfig.grammar.member_group_choose;
const grouped = liveOperations.flatMap((id) => (contractOf(id).body?.member_groups ?? []).map((group) => ({ id, choose: group.choose, members: group.members.map((member) => `g1/body:${member}`) })));
const under = (ref, group) => ref === group || ref.startsWith(`${group}.`);
const plan = async (operations, answers = {}) => operationHandlers.operation_plan(await sharedRuntime(), { goal: { operations }, answers }, signal);
const listUnder = (reply, group) => rowsOf(reply.written_lists).find((list) => under(list.ref, group));
const written = (list) => ({ [list.ref]: { each: [Object.fromEntries(list.members.map((member) => [member, member === "path" ? "a.json" : "e30="]))] } });
const asksFor = (reply, members) => questionsOf(reply).filter((question) => JSON.stringify(question.form?.one_of) === JSON.stringify(members));
const sideAnswer = async (id, reply, side) => {
  const list = listUnder(reply, side);
  if (list !== undefined) return written(list);
  const form = await (await sharedRuntime()).planning.form(id);
  const kinds = new Map(valueSourceOf(id).members.map((member) => [`g1/${member.member}`, member.kind]));
  const refs = optionalOf(reply).flatMap((row) => row.form.members ?? [row.ref]).filter((ref) => under(ref, side));
  return refs.map((ref) => ({ ref, member: ref.slice(ref.indexOf("/") + 1) }))
    .flatMap(({ ref, member }) => (kinds.get(ref) === "identity" ? [{ id: guid(1) }] : [{ value: form.standIn(member) ?? {} }, { value: ["https://example.test/record"] }]).map((answer) => ({ ref, member, answer })))
    .filter(({ member, answer }) => answer.value === undefined || form.violations(member, answer.value).length === 0)
    .map(({ ref, answer }) => ({ [ref]: answer }))[0];
};
const setsShown = (reply) => optionalOf(reply).concat(questionsOf(reply), rowsOf(reply.valid_refs).filter((row) => row.form !== null).map((row) => ({ form: reply.forms[row.form] }))).flatMap((row) => typeof row.form?.from_record === "string" ? rowsOf(reply.record_sources[row.form.from_record]) : row.form?.from_record ?? []).flatMap((entry) => entry.set ?? []);
const refsShown = (reply) => [...optionalOf(reply), ...questionsOf(reply)].flatMap((row) => [row.ref.replace(/\/(?:choice|required):/u, "/"), ...row.form?.members ?? []]).concat(rowsOf(reply.written_lists).map((list) => list.ref));

test("the first plan states every member group: one that needs a member is asked, one that takes at most one is only shown", async () => {
  assert.deepEqual([...new Set(grouped.map((group) => group.choose))].sort(), [atMost, exactly].sort());
  for (const { id, choose, members } of grouped) {
    const reply = await plan([id]);
    assert.equal(asksFor(reply, members).length, choose === exactly ? 1 : 0, id);
    assert.deepEqual(reply[atMost], choose === atMost ? [members] : undefined, id);
    if (choose === exactly) assert.ok(!(reply.without_content ?? []).some((ref) => members.includes(ref)), `${id}: an open question is not a write without content`);
  }
});

test("either side given closes the other: its inputs, choices, lists and item definition leave the plan, and the rule is no longer shown", async () => {
  for (const { id, members } of grouped) {
    const first = await plan([id]);
    for (const side of members) {
      const answers = await sideAnswer(id, first, side);
      assert.ok(answers !== undefined, `${id}: nothing under ${side} can be answered`);
      const reply = await plan([id], answers);
      assert.equal(reply[atMost], undefined, id);
      assert.deepEqual(asksFor(reply, members), [], id);
      const unknown = await plan([id], { ...answers, "g1/nowhere": { value: true } }).then(() => assert.fail(id), (error) => error.details.reply);
      const valid = rowsOf(unknown.valid_refs).map((row) => row.ref.replace(/\/(?:choice|required):/u, "/"));
      assert.ok(valid.length > 0, id);
      for (const other of members.filter((member) => member !== side)) {
        assert.deepEqual([...valid, ...setsShown(reply), ...setsShown(unknown)].filter((ref) => under(ref, other)), [], `${id} ${side}`);
        assert.deepEqual(refsShown(reply).filter((ref) => under(ref, other)), [], `${id} ${side}`);
        assert.deepEqual((reply.without_content ?? []).filter((ref) => under(ref, other)), [], `${id} ${side}`);
      }
      assert.deepEqual(Object.keys(reply.definitions ?? {}).map(Number), rowsOf(reply.written_lists).flatMap((list) => list.definition ?? []), `${id} ${side}`);
    }
  }
});

test("two members of a group are refused at once, whatever else is still open, for every operation with a group", async () => {
  for (const { id, members } of grouped) {
    const first = await plan([id]);
    const sides = await Promise.all(members.map((side) => sideAnswer(id, first, side)));
    assert.ok(sides.every((answers) => answers !== undefined), id);
    await assert.rejects(plan([id], Object.assign({}, ...sides)), (error) => error.code === "answers_refused" && members.every((member) => error.message.includes(member)), id);
  }
});

test("only a group that needs a member keeps a plan from running without one", async () => {
  for (const { id, choose, members } of grouped) {
    const reply = await planOf(await sharedRuntime(), { goal: { operations: [id] }, answers: {} });
    const answers = {};
    for (const question of reply.questions) {
      if (question.answer_forms.one_of !== undefined) continue;
      answers[question.ref] = question.answer_forms.id !== undefined ? { id: guid(1) } : { value: question.answer_forms.values?.at(-1) ?? "Sales" };
    }
    const settled = await planOf(await sharedRuntime(), { goal: { operations: [id] }, answers });
    assert.equal(settled.runnable, choose === atMost, `${id}: ${settled.questions.map((question) => question.ref)}`);
    if (choose === exactly) assert.deepEqual(settled.questions.map((question) => question.answer_forms.one_of), [members], id);
  }
});

test("content copied from an earlier read counts as the member given, and another member given keeps the copy away", async () => {
  for (const { id, members } of grouped) {
    const [entry] = valueSourceOf(id).content;
    const read = entry.handed_over_by[0].operation;
    const copied = await planOf(await sharedRuntime(), { goal: { operations: [read, id] }, answers: {} });
    assert.ok(copied.proposed.some((proposal) => proposal.ref === `g2/${entry.input}`), id);
    assert.ok(!copied.questions.some((question) => question.answer_forms.one_of !== undefined), id);
    assert.deepEqual(copied.exclusive, [], id);
    const first = await plan([id]);
    for (const side of members.filter((member) => !under(`g1/${entry.input}`, member))) {
      const answers = Object.fromEntries(Object.entries(await sideAnswer(id, first, side)).map(([ref, answer]) => [ref.replace("g1/", "g2/"), answer]));
      const kept = await plan([read, id], answers);
      const step = (ref) => ref.replace("g2/", "g1/");
      assert.deepEqual(refsShown(kept).filter((ref) => ref.startsWith("g2/") && under(step(ref), `g1/${entry.input}`)), [], id);
      const internal = await planOf(await sharedRuntime(), { goal: { operations: [read, id] }, answers });
      assert.deepEqual(internal.proposed.filter((proposal) => proposal.content !== undefined), [], id);
    }
  }
});
