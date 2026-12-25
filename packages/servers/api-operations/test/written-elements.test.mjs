import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, sharedRuntime, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { expandedForm } from "./support/form-replies.mjs";
import { contractOf, guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { listParts, valueAt } from "./support/list-elements.mjs";
import { planOf } from "./support/plan-groups.mjs";
import { settledRun, writeRows } from "./support/runs.mjs";
import { fakeService } from "./support/service.mjs";

const invalid = (error) => error.code === "answers_refused";
const planned = async (id, answers) => planOf(await sharedRuntime(), { goal: { operations: [id] }, answers });
const boundTo = (plan, ref) => plan.inputs.find((input) => input.ref === ref)?.binding?.value;

test("a branch answered beside the written list that holds the choice fills the elements that name none, agrees with those that name it and is refused where one names another, for every such choice", async () => {
  const seen = new Set();
  for (const id of liveOperations.filter((entry) => (valueSourceOf(entry).choices ?? []).some((choice) => choice.at.includes("[]")))) {
    const bare = await planned(id, {});
    const form = expandedForm(await operationHandlers.operation_form(await sharedRuntime(), { id }));
    for (const { at, selected_by: { member: selector } = {}, branches } of valueSourceOf(id).choices) {
      const list = bare.written_lists.find((entry) => at.startsWith(`${entry.ref.slice("g1/".length)}[]`));
      if (list === undefined || selector === undefined) continue;
      const own = selector.slice(`${list.ref.slice("g1/".length)}[].`.length);
      for (const { value } of branches) {
        const outer = Object.entries(listParts(id, form, list).rules.by_value).find(([, values]) => Object.values(values).some((members) => members.has(own)));
        const parts = listParts(id, form, list, { [own]: value, ...(outer === undefined ? {} : { [outer[0]]: Object.keys(outer[1]).find((entry) => outer[1][entry].has(own)) }) });
        const given = (members) => ({ [`g1/choice:${at}`]: { branch: value }, ...(members.length === 0 ? {} : { [list.ref]: { each: [parts.element(members)] } }) });
        const without = await planned(id, given(parts.taken.filter((member) => member !== own)));
        assert.deepEqual([boundTo(without, `g1/${selector}`)].flat(9), [value], `${id} ${at}`);
        const agreed = await planned(id, given(parts.taken));
        assert.deepEqual([boundTo(agreed, `g1/${selector}`)].flat(9), [value], `${id} ${at}`);
        for (const other of branches.filter((branch) => branch.value !== value)) await assert.rejects(planned(id, { ...given(parts.taken), [`g1/choice:${at}`]: { branch: other.value } }), invalid, `${id} ${at}`);
        seen.add(`${id} ${at}`);
      }
    }
  }
  assert.ok(seen.size >= 10, [...seen].join(", "));
});

test("the question about a member some elements leave out takes one value or one for each element, and no answer to it is passed over", async () => {
  const list = "g1/body:parameters";
  const each = [{ name: "a", value: "1", type: "Integer" }, { name: "b", value: "2" }];
  const type = `${list}[].type`;
  const plan = (value) => planned("fabric/515", { [list]: { each }, [type]: { value } });
  assert.deepEqual(boundTo(await plan(["Integer", "Text"]), type), ["Integer", "Text"]);
  assert.deepEqual(boundTo(await plan("Integer"), type), ["Integer", "Integer"]);
  const lacking = { [list]: { each: each.map(({ name, value }) => ({ name, value })) } };
  assert.deepEqual(boundTo(await planned("fabric/515", { ...lacking, [type]: { value: ["Text", "Integer"] } }), type), ["Text", "Integer"]);
  await assert.rejects(planned("fabric/515", { ...lacking, [type]: { value: ["Text"] } }), invalid);
  for (const value of ["Text", ["Text"], ["Text", "Text"], ["Integer", "Text", "Text"], [["Text"]], null]) await assert.rejects(plan(value), invalid, JSON.stringify(value));
  await assert.rejects(planned("fabric/515", { [list]: { each: [each[0]] }, [`${list}[].name`]: { value: "other" } }), invalid);
});

test("a list whose elements hold only the choice gets one element in each element that leaves it out, beside one that gives it", async () => {
  const list = "g1/body:policyRules";
  const element = { displayName: "a", conditions: [{ type: "Static", value: true }] };
  const plan = (each) => planned("fabric/841", { [list]: { each }, "g1/choice:body:policyRules[].effects[]": { branch: "Allow" } });
  for (const each of [[element, element], [element, { ...element, effects: [{ type: "Allow" }] }], [{ ...element, effects: [{ type: "Allow" }] }, element]]) assert.deepEqual(boundTo(await plan(each), `${list}[].effects[].type`), [["Allow"], ["Allow"]]);
});

test("a member answered before its choice is kept, and the question about the choice says that it is not checked yet", async () => {
  const ref = "g1/body:configuration.interval";
  const { questions } = await planned("fabric/212", { [ref]: { value: "nonsense" } });
  assert.match(questions.find((question) => question.kind === "choice").note, new RegExp(`not checked until this is answered: ${ref.replaceAll(".", "\\.")}$`, "u"));
});

const rules = "g1/body:decisionRules";
const permission = [{ attributeName: "Path", attributeValueIncludedIn: ["*"] }, { attributeName: "Action", attributeValueIncludedIn: ["Read"] }];
const column = { tablePath: "/Tables/a", columnNames: ["x"], columnEffect: "Permit", columnAction: ["Read"] };
const limited = { permission, constraints: { columns: [column] } };

test("the question about a member that is itself a list takes the list for every element, or one list for each", async () => {
  const { columnAction: _left, ...lacking } = column;
  const action = `${rules}[].constraints.columns[].columnAction`;
  const plan = (value) => planned("fabric/355", { [rules]: { each: [{ permission, constraints: { columns: [column, lacking] } }] }, ...(value === undefined ? {} : { [action]: { value } }) });
  assert.equal((await plan()).questions.find((question) => question.ref === action).answer_forms.each_element, true);
  for (const value of [["Read"], [[["Read"], ["Read"]]]]) assert.deepEqual(boundTo(await plan(value), action), [[["Read"], ["Read"]]]);
  for (const value of ["Read", [["Read"]], [["Read"], ["Read"]], [[["Read"]]]]) await assert.rejects(plan(value), invalid, JSON.stringify(value));
});

test("a nested list given empty is in the request as given, with one element and with two, and one given as null or under another name is refused", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const sent = async (each) => {
    const made = await answered(api, ["fabric/355"], { set: false, preset: { [rules]: { each }, "g1/body:name": { value: "role" }, "g1/body:members.microsoftEntraMembers[].tenantId": { value: [guid(5)] }, "g1/body:members.microsoftEntraMembers[].objectId": { value: [guid(6)] } } });
    if (made.refusal !== undefined) throw made.refusal;
    assert.deepEqual(made.plan.blocked, []);
    const run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    assert.equal(run.status, "needs_confirmation", JSON.stringify(run.error));
    return writeRows(run)[0].body.decisionRules;
  };
  const empty = { permission, constraints: { columns: [] } };
  for (const each of [[empty], [limited, empty], [empty, limited], [{ permission }, limited]]) assert.deepEqual(await sent(each), each);
  const refused = [{ columns: null }, null, {}, { columns: [null] }, { columns: [{}] }, { columns: "x" }, { columnz: [column] }].map((constraints) => ({ permission, constraints }));
  for (const rule of refused) for (const each of [[rule], [limited, rule]]) await assert.rejects(sent(each), invalid, JSON.stringify(each));
});

test("an empty nested list is kept or refused, never dropped, for every nested list of a list a person writes", async () => {
  let kept = 0;
  for (const id of liveOperations.filter((entry) => contractOf(entry).method !== "GET")) {
    const { written_lists: lists } = await planned(id, {});
    for (const list of lists) for (const nested of new Set(list.members.filter((member) => member.includes("[].")).map((member) => member.slice(0, member.lastIndexOf("[]."))))) {
      const form = expandedForm(await operationHandlers.operation_form(await sharedRuntime(), { id }));
      const parts = listParts(id, form, list);
      const element = parts.element(parts.taken);
      const holder = nested.includes(".") ? valueAt(element, nested.slice(0, nested.lastIndexOf("."))) : element;
      if (holder?.[nested.slice(nested.lastIndexOf(".") + 1)] === undefined) continue;
      holder[nested.slice(nested.lastIndexOf(".") + 1)] = [];
      const made = await planned(id, { [list.ref]: { each: [element] } }).catch((error) => error);
      if (made instanceof Error) { assert.ok(invalid(made) && made.message.includes(list.ref.slice("g1/body:".length)), `${id} ${list.ref} ${nested}: ${made.message}`); continue; }
      for (const member of list.members.filter((entry) => entry.startsWith(`${nested}[].`) && !entry.slice(nested.length + 3).includes("[]"))) assert.deepEqual(boundTo(made, `${list.ref}[].${member}`).flat(nested.split("[].").length - 1), [[]], `${id} ${list.ref} ${member}`);
      kept += 1;
    }
  }
  assert.ok(kept >= 8, String(kept));
});
