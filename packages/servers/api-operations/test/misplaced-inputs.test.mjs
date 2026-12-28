import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { branchMembersOf, formOf, rowsOf } from "./support/plan-groups.mjs";
import { refusedAs } from "./support/refusals.mjs";

const planWith = async (id, answers = {}) => operationHandlers.operation_plan(await sharedRuntime(), { goal: { operations: [id] }, answers });
const composed = async (id, values) => {
  const api = await sharedRuntime();
  const entry = api.catalog.entry(id);
  return api.executor.invoker.compose({ plane: entry.provider, id: entry.reference_id, values });
};
const refOf = (address) => `g1/${address.replace(/^path:/u, "path_parameters:")}`;

const runs = liveOperations.filter((id) => contractOf(id).job?.role === "run");
const alone = liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.alone !== undefined).map((member) => ({ id, member })));

test("the plan shows where each job type takes its parameters, before and after the job type is given, and nothing for another", async () => {
  assert.deepEqual(runs, ["fabric/370"]);
  for (const id of runs) {
    const { inputs, job_types } = contractOf(id).job;
    const execution = refOf(inputs.execution);
    const forms = { RunNotebook: { value: { parameters: { "<name>": { value: "<value>", type: "string" } } } }, Pipeline: { value: { parameters: { "<name>": "<value>" } } } };
    assert.deepEqual(Object.values(job_types).map((entry) => entry.job_type).sort(), Object.keys(forms).sort());
    assert.deepEqual((await planWith(id)).by_job, { [execution]: forms });
    for (const [jobType, form] of Object.entries(forms)) {
      assert.deepEqual((await planWith(id, { [refOf(inputs.job_type)]: jobType })).by_job, { [execution]: { [jobType]: form } });
      assert.equal((await planWith(id, { [refOf(inputs.job_type)]: jobType, [execution]: form })).by_job, undefined);
    }
    assert.equal((await planWith(id, { [refOf(inputs.job_type)]: "Execute" })).by_job, undefined);
  }
});

test("a list of parameters is refused for a job type that takes them elsewhere, in the plan and in the request, and sent for another", async () => {
  for (const id of runs) {
    const { inputs, job_types } = contractOf(id).job;
    const list = [{ name: "label", type: "Text", value: "probe" }];
    const target = { "path:workspaceId": guid(1), "path:itemId": guid(2) };
    for (const { job_type: jobType } of Object.values(job_types)) {
      await assert.rejects(planWith(id, { [refOf(inputs.job_type)]: jobType, [refOf(inputs.parameters)]: list }), (error) => {
        refusedAs(refOf(inputs.parameters), "give the parameters in body:executionData")(error);
        const form = JSON.parse(error.message.slice(error.message.indexOf("{"), error.message.lastIndexOf("}") + 1));
        assert.deepEqual(Object.keys(form), ["value"]);
        return true;
      });
      const { error } = await composed(id, { ...target, [inputs.job_type]: jobType, [inputs.parameters]: list });
      assert.equal(error.code, "input_misplaced");
      assert.deepEqual(error.refusals.map((entry) => entry.member), [inputs.parameters]);
      assert.equal(JSON.stringify(error).includes("probe"), false);
      assert.ok(error.refusals[0].correction.includes('as {"parameters":'));
      assert.equal((await composed(id, { ...target, [inputs.job_type]: jobType, [inputs.execution]: { parameters: { label: "probe" } } })).error, undefined);
    }
    assert.equal((await composed(id, { ...target, [inputs.job_type]: "Execute", [inputs.parameters]: list })).error, undefined);
    assert.equal((await planWith(id, { [refOf(inputs.job_type)]: "Execute", [refOf(inputs.parameters)]: list })).by_job, undefined);
  }
});

test("a value an input takes alone is shown with it, sent by itself, and refused beside another input of its object", async () => {
  assert.deepEqual(alone.map(({ id }) => id).sort(), ["power-bi/109", "power-bi/182"]);
  for (const { id, member } of alone) {
    const ref = `g1/${member.member}`;
    const reply = await planWith(id);
    const row = rowsOf(reply.optional).find((entry) => entry.ref === ref);
    assert.deepEqual(reply.forms[row.form].alone, [false]);
    const path = Object.fromEntries(contractOf(id).path_parameters.members.map(({ name }) => [`path:${name}`, guid(1)]));
    assert.equal((await composed(id, { ...path, [member.member]: false })).error, undefined);
    assert.equal((await composed(id, { ...path, [member.member]: true, "body:value.days": ["Monday"] })).error, undefined);
    for (const days of [["Monday"], []]) {
      const { error } = await composed(id, { ...path, [member.member]: false, "body:value.days": days });
      assert.equal(error.code, "input_misplaced");
      assert.deepEqual(error.refusals.map((entry) => entry.member), ["body:value.days"]);
    }
    await assert.rejects(planWith(id, { [ref]: false, "g1/body:value.days": ["Monday"] }), (error) => {
      refusedAs("g1/body:value.days", "leave it out: with body:value.enabled false")(error);
      assert.equal(rowsOf(error.details.reply.questions).some((question) => question.ref.startsWith("g1/body:value.")), false);
      return true;
    });
    await assert.rejects(planWith(id, { [ref]: false, "g1/body:value.days": ["Funday"] }), refusedAs("g1/body:value.days", "leave it out"));
    await assert.rejects(planWith(id, { [ref]: false, "g1/body:value.times": ["09:15"], "g1/body:value.days": ["Monday"] }), (error) => {
      for (const part of ["g1/body:value.times: the value", "time-of-day-hh:00-or-hh:30", "g1/body:value.times: leave it out", "g1/body:value.days: leave it out"]) assert.ok(error.message.includes(part), error.message);
      return true;
    });
    assert.ok(rowsOf((await planWith(id, { "g1/body:value.days": ["Monday"] })).questions).some((question) => question.ref === "g1/body:value.localTimeZoneId"));
  }
});

test("an input that nothing may stand beside leaves nothing else on offer, and says what leaving it out does", async () => {
  for (const { id, member } of alone) {
    const ref = `g1/${member.member}`;
    const beside = (reply) => rowsOf(reply.optional).filter((row) => row.ref.startsWith("g1/body:value.") && row.ref !== ref);
    const bare = await planWith(id);
    assert.ok(beside(bare).length > 0);
    assert.match(bare.if_omitted[ref].effect, /while it is off, new days and times are accepted but not kept/u);
    assert.deepEqual(beside(await planWith(id, { [ref]: false })), []);
    assert.ok(beside(await planWith(id, { [ref]: true })).length > 0);
  }
});

test("a list of parameters is on offer only while the job type may take it", async () => {
  for (const id of runs) {
    const { inputs, job_types } = contractOf(id).job;
    const list = refOf(inputs.parameters);
    const offers = async (answers) => {
      const reply = await planWith(id, answers);
      return [...rowsOf(reply.written_lists), ...rowsOf(reply.optional)].filter((row) => row.ref.startsWith(list)).length;
    };
    assert.ok(await offers({}) > 0);
    assert.ok(await offers({ [refOf(inputs.job_type)]: "Execute" }) > 0);
    for (const { job_type: jobType } of Object.values(job_types)) for (const execution of [{}, { [refOf(inputs.execution)]: { value: { parameters: {} } } }]) assert.equal(await offers({ [refOf(inputs.job_type)]: jobType, ...execution }), 0, jobType);
  }
});

test("a name with a stated form is asked for with its greatest length", async () => {
  for (const [id, longest] of [["fabric/237", 89], ["fabric/528", 99], ["fabric/829", 128]]) {
    const reply = await planWith(id);
    const form = reply.forms[rowsOf(reply.questions).find((row) => row.ref === "g1/body:displayName").form];
    assert.equal(form.max_length, longest);
    const contract = await (await sharedRuntime()).planning.form(id);
    assert.equal(contract.violations("body:displayName", "a".repeat(longest + 1))[0].bound, "max_length");
  }
});

test("every text the contract limits is on offer with its greatest length, also a required one beside the branch it belongs to", async () => {
  const api = await sharedRuntime();
  const counts = { shown: 0, in_branch: 0, after_branch: 0 };
  for (const id of liveOperations) {
    const contract = await api.planning.form(id);
    const limited = valueSourceOf(id).members.filter((member) => member.kind === "person" && contract.taken(member.member)?.max_length !== undefined);
    if (limited.length === 0) continue;
    const bare = await planWith(id);
    for (const { member } of limited) {
      const ref = `g1/${member}`;
      const longest = contract.taken(member).max_length;
      const choice = valueSourceOf(id).choices?.find(({ branches }) => branches.some((branch) => branch.members.includes(member)));
      const listed = choice === undefined ? undefined : branchMembersOf(bare, `g1/choice:${choice.at}`).find((entry) => entry.ref === ref);
      if (listed?.optional === false) { assert.equal(bare.forms[listed.form]?.max_length, longest, `${id} ${member}`); counts.in_branch += 1; }
      const shown = formOf(bare, ref);
      if (shown !== undefined) { assert.equal(shown.max_length, longest, `${id} ${member}`); counts.shown += 1; continue; }
      const { name, value } = choice.branches.find((branch) => branch.members.includes(member));
      const opened = await planWith(id, { [`g1/choice:${choice.at}`]: { branch: listed?.branch ?? name ?? value } });
      assert.equal(formOf(opened, ref)?.max_length, longest, `${id} ${member}`);
      counts.after_branch += 1;
    }
  }
  assert.ok(counts.shown >= 45 && counts.in_branch >= 3 && counts.after_branch >= 1, JSON.stringify(counts));
});

test("a branch shows the values of each member it requires from a fixed list, beside the branch and before it is chosen", async () => {
  let shown = 0;
  for (const id of liveOperations) {
    const { members, choices = [] } = valueSourceOf(id);
    const listed = choices.flatMap(({ at, branches }) => branches.flatMap((branch) => branch.required.map((member) => ({ at, member })))).filter(({ member }) => members.find((entry) => entry.member === member)?.kind === "fixed_values");
    if (listed.length === 0) continue;
    const bare = await planWith(id);
    for (const { at, member } of listed) {
      const entry = branchMembersOf(bare, `g1/choice:${at}`).find((row) => row.ref === `g1/${member}` && !row.optional);
      if (entry === undefined) continue;
      if (members.find((held) => held.member === member).source.fixed_value !== undefined) continue;
      assert.ok(Array.isArray(bare.values[bare.forms[entry.form]?.values]), `${id} ${member}`);
      shown += 1;
    }
  }
  assert.ok(shown >= 30, String(shown));
});

test("the plan shows a schedule's parameters in the form its job type takes", async () => {
  const api = await sharedRuntime();
  const { run_parameters: run } = await api.planning.form("fabric/370");
  const { parameters: _parameters, ...inputs } = run.inputs;
  const planning = { ...api.planning, form: async (id) => ({ ...await api.planning.form(id), ...(id === "fabric/372" ? { run_parameters: { ...run, inputs } } : {}) }) };
  const planned = async (answers) => operationHandlers.operation_plan({ ...api, planning }, { goal: { operations: ["fabric/372"] }, answers });
  assert.deepEqual((await planned({})).by_job, { "g1/body:executionData": { RunNotebook: run.forms.RunNotebook, Pipeline: run.forms.Pipeline } });
  assert.deepEqual((await planned({ "g1/path_parameters:jobType": { value: "Pipeline" } })).by_job, { "g1/body:executionData": { Pipeline: run.forms.Pipeline } });
});

test("a list whose members are looked up says in its refusal how it is answered", async () => {
  await assert.rejects(planWith("fabric/223", { "g1/body:executionData.parameters": { each: [{ parameterName: "Region", value: "west" }] } }), /answered member by member, as <list>\[\]\.<member>: with each for the records/u);
});

test("only a full or half hour is taken where the source allows no other", async () => {
  const named = liveOperations.filter((id) => valueSourceOf(id).members.some((member) => member.form?.named === "time-of-day-hh:00-or-hh:30"));
  assert.deepEqual(named.sort(), ["power-bi/103", "power-bi/109", "power-bi/155", "power-bi/176", "power-bi/182"]);
  const form = await (await sharedRuntime()).planning.form("power-bi/109");
  assert.deepEqual(form.violations("body:value.times", ["09:30", "00:00"]), []);
  assert.equal(form.violations("body:value.times", ["09:15"]).length, 1);
});
