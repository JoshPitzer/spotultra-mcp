import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { buildPlan, parsePlanRequest, planView } from "../dist/src/planning/index.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { elementRules } from "./support/contract-elements.mjs";
import { answered, descriptorFor } from "./support/driver.mjs";
import { listParts, valueAt as at } from "./support/list-elements.mjs";
import { inputEntries, optionalEntries, planOf, rowsOf, writtenListEntries } from "./support/plan-groups.mjs";
import { contractOf, liveOperations, sample, setDotted, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { settledRun, writeRows } from "./support/runs.mjs";
import { expandedForm } from "./support/form-replies.mjs";

const writes = liveOperations.filter((id) => contractOf(id).method !== "GET" && valueSourceOf(id).members.some((member) => member.member.startsWith("body:") && member.member.includes("[].")));

test("every list of a request body whose elements a person writes is offered as a whole and takes one object for each element, a file among the members where one is taken; the run sends the elements as given", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sweep-written-"));
  const files = join(root, "files");
  await mkdir(files);
  await writeFile(join(files, "part-one.txt"), "first part");
  await writeFile(join(files, "part-two.txt"), "second part");
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls), { files_root: files });
  const counts = { operations: 0, lists: 0, planned: 0, confirmed: 0, with_file: 0, mixed: 0, refused: {} };
  for (const id of writes) {
    const bare = await planOf(api, { goal: { operations: [id] }, answers: {} });
    const offered = writtenListEntries(bare);
    const shown = rowsOf(planView(bare).written_lists);
    assert.deepEqual(shown.map((entry) => [entry.ref, entry.members]), offered.map((entry) => [entry.ref, [...entry.members]]), id);
    if (offered.length === 0) continue;
    counts.operations += 1;
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    for (const list of offered) {
      counts.lists += 1;
      const address = list.ref.slice("g1/".length);
      const elements = [0, 1].map((index) => {
        const element = {};
        for (const member of list.members) {
          const found = descriptorFor(form, `${address}[].${member}`);
          if ((list.files ?? []).includes(member)) { setDotted(element, member, { file: index === 0 ? "part-one.txt" : "part-two.txt" }); continue; }
          if (found === undefined || found.descriptor.credential_input !== undefined) continue;
          const value = sample(found.descriptor, member.split(".").at(-1));
          if (value !== null && typeof value === "object") continue;
          setDotted(element, member, value);
        }
        return element;
      });
      if (elements.some((element) => Object.keys(element).length === 0)) continue;
      let made;
      try { made = await answered(api, [id], { set: false, preset: { [list.ref]: { each: elements } } }); }
      catch (error) { counts.refused[error.code] = (counts.refused[error.code] ?? 0) + 1; assert.equal(error.code, "answers_refused", `${id} ${list.ref}: ${error.code} ${error.message}`); continue; }
      if (made.refusal !== undefined) { counts.refused[made.refusal.code] = (counts.refused[made.refusal.code] ?? 0) + 1; continue; }
      counts.planned += 1;
      const first = list.members.find((member) => Object.hasOwn(elements[0], member.split(".")[0]));
      const bound = inputEntries(made.plan).find((input) => input.ref === `${list.ref}[].${first}`);
      assert.ok(bound?.binding?.kind === "value" && Array.isArray(bound.binding.value) && bound.binding.value.length === 2 || bound?.binding?.kind === "files" && bound.binding.files.length === 2, `${id} ${list.ref}: ${JSON.stringify(bound)}`);
      assert.ok(!writtenListEntries(made.plan).some((entry) => entry.ref === list.ref), `${id}: an answered list is no longer offered`);
      if (!made.plan.runnable) continue;
      const run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
      assert.notEqual(run.error?.code, "value_unplaceable", `${id} ${list.ref}: ${run.error?.message}`);
      if (run.status !== "needs_confirmation") continue;
      const body = writeRows(run)[0].body;
      const sent = address.slice("body:".length).split(".").reduce((value, key) => value?.[key], body);
      assert.equal(sent?.length, 2, `${id} ${list.ref}: ${JSON.stringify(body).slice(0, 300)}`);
      if ((list.files ?? []).some((member) => Object.hasOwn(elements[0], member.split(".")[0]))) {
        const member = list.files[0];
        assert.deepEqual(sent.map((element) => member.split(".").reduce((value, key) => value?.[key], element)?.file), ["part-one.txt", "part-two.txt"], `${id} ${list.ref}`);
        counts.with_file += 1;
        const content = Buffer.from("{}").toString("base64");
        const mixed = structuredClone(elements);
        setDotted(mixed[1], member, content);
        const beside = await settledRun(api, { goal: made.goal, answers: { ...made.answers, [list.ref]: { each: mixed } } }, signal);
        assert.equal(beside.status, "needs_confirmation", `${id} ${list.ref}: ${beside.error?.message}`);
        const both = address.slice("body:".length).split(".").reduce((value, key) => value?.[key], writeRows(beside)[0].body);
        const shown = both.map((element) => member.split(".").reduce((value, key) => value?.[key], element));
        assert.equal(shown[0].file, "part-one.txt", `${id} ${list.ref}`);
        assert.ok(shown[1] !== undefined && shown[1].file === undefined, `${id} ${list.ref}: ${JSON.stringify(shown)}`);
        counts.mixed += 1;
      }
      counts.confirmed += 1;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.lists >= 60 && counts.planned >= 40 && counts.confirmed >= 25 && counts.with_file >= 10 && counts.mixed === counts.with_file, JSON.stringify(counts));
});

const sortedRules = (rules) => Object.fromEntries(Object.entries(rules ?? {}).sort().map(([member, values]) => [member, Object.fromEntries(Object.entries(values).sort().map(([value, members]) => [value, [...members].sort()]))]));

test("a plan alone says which members a list's element takes, which may be left out and which only another value needs, as the published contract has it, for every list a person writes", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const seen = { lists: 0, optional: 0, parts: 0, by_value: 0, filled: 0 };
  for (const id of writes) {
    const internal = await planOf(api, { goal: { operations: [id] }, answers: {} });
    const plan = planView(internal);
    const optionalForms = new Map(rowsOf(plan.optional).map((row) => [row.ref, plan.forms[row.form]]));
    for (const list of rowsOf(plan.written_lists)) {
      const label = `${id} ${list.ref}`;
      const rules = elementRules(id, list.ref.slice("g1/".length));
      const filled = rules.single.map(({ member }) => member);
      const outside = internal.inputs.filter((input) => input.ref.startsWith(`${list.ref}[].`) && !["person", "fixed_values", "option"].includes(input.kind)).map((input) => input.ref.slice(`${list.ref}[].`.length));
      const written = rules.leaves.filter((member) => !filled.includes(member) && !outside.includes(member));
      assert.deepEqual([...list.members].sort(), written.sort(), label);
      const part = (entry) => !rules.leaves.includes(entry);
      assert.deepEqual([...list.optional ?? []].sort(), [...rules.optional].filter((entry) => part(entry) ? list.members.some((member) => member.startsWith(`${entry}.`) && !rules.optional.has(member)) : list.members.includes(entry)).sort(), label);
      assert.deepEqual(sortedRules(list.by_value), sortedRules(rules.by_value), label);
      for (const member of list.members) if (optionalForms.has(`${list.ref}[].${member}`)) assert.notDeepEqual(optionalForms.get(`${list.ref}[].${member}`), { value: true }, `${label} ${member} is listed twice`);
      seen.lists += 1;
      seen.optional += (list.optional ?? []).filter((entry) => !part(entry)).length;
      seen.parts += (list.optional ?? []).filter(part).length;
      seen.by_value += list.by_value === undefined ? 0 : 1;
      seen.filled += filled.length;
    }
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.lists >= 160 && seen.optional >= 100 && seen.parts >= 5 && seen.by_value >= 3 && seen.filled >= 100, JSON.stringify(seen));
});

test("an element that leaves out what the plan lets it leave out is sent without it, beside one that gives everything, and a member with one allowed value is sent where its element needs it", async (t) => {
  const bodies = [];
  const service = fakeService([]);
  const api = await corpusRuntime(t, async (url, init) => {
    const body = init.body == null ? init.body : await new Response(init.body).text();
    if (typeof body === "string") bodies.push(body);
    return service(url, { ...init, body });
  });
  const seen = { lists: 0, sent: 0, filled: 0, in_request: 0, unbuilt: {} };
  for (const id of writes) {
    const bare = await planOf(api, { goal: { operations: [id] }, answers: {} });
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    const parts = (list) => listParts(id, form, list);
    const lists = writtenListEntries(bare);
    const grouped = lists.filter((list) => bare.questions.some((question) => (question.answer_forms.one_of ?? []).some((member) => member.startsWith(`${list.ref}[].`))));
    for (const list of lists) {
      const { address, rules, taken, element } = parts(list);
      seen.lists += 1;
      const inPart = (member) => [...rules.optional].some((entry) => member === entry || member.startsWith(`${entry}.`));
      const required = taken.filter((member) => !inPart(member));
      const given = required.length > 0 ? required : taken.filter((member) => rules.optional.has(member)).slice(0, 1);
      const unbuilt = (reason) => { (seen.unbuilt[reason] ??= []).push(`${id} ${address}`); };
      const beside = grouped.includes(list) ? [] : grouped.slice(0, 1).map((entry) => { const built = parts(entry); return [entry.ref, { each: [built.element(built.taken)] }]; });
      let made;
      try { made = await answered(api, [id], { set: false, preset: { ...Object.fromEntries(beside), [list.ref]: { each: [element(taken), element(given)] } } }); }
      catch (error) { unbuilt(error.code); continue; }
      if (made.refusal !== undefined) { unbuilt(made.refusal.message.slice(0, 160)); continue; }
      if (!made.plan.runnable) { unbuilt(`open ${made.plan.questions.map((question) => question.ref)}`); continue; }
      const run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
      if (run.status !== "needs_confirmation") { unbuilt(run.error?.code ?? run.status ?? JSON.stringify(run).slice(0, 300)); continue; }
      const [full, least] = at(writeRows(run)[0].body, address.slice("body:".length));
      for (const { member, value } of rules.single) {
        assert.equal(at(full, member), value, `${id} ${address} ${member}`);
        assert.equal(at(least, member), inPart(member) ? undefined : value, `${id} ${address} ${member}`);
        seen.filled += 1;
      }
      for (const member of taken.filter((entry) => !given.includes(entry))) assert.equal(at(least, member), undefined, `${id} ${address} ${member} was left out`);
      seen.sent += 1;
      if (rules.single.length === 0) continue;
      bodies.length = 0;
      const done = await settledRun(api, { run_id: run.run_id, confirm: run.confirmation.digest }, signal);
      if (bodies.length === 0) { unbuilt(`not sent: ${done.error?.message}`); continue; }
      const request = bodies.map((body) => at(JSON.parse(body), address.slice("body:".length))).find((elements) => elements !== undefined);
      for (const { member, value } of rules.single) assert.deepEqual(request.map((entry) => at(entry, member)), [value, inPart(member) ? undefined : value], `${id} ${address} ${member} in the request sent`);
      seen.in_request += 1;
    }
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.sent >= 130 && seen.filled >= 100 && seen.in_request >= 100, JSON.stringify(seen));
});

test("a value left out in one element is filled in there when one is allowed and asked for plainly when several are, and each element makes its own choice, for every list with such a member", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const seen = { single: 0, several: 0, by_value: 0 };
  for (const id of writes) {
    const bare = await planOf(api, { goal: { operations: [id] }, answers: {} });
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    for (const list of writtenListEntries(bare)) {
      const address = list.ref.slice("g1/".length);
      const rules = elementRules(id, address);
      const open = (member) => !member.includes("[].") && ![...rules.optional].some((entry) => member.startsWith(`${entry}.`)) && !Object.values(rules.by_value).some((values) => Object.values(values).some((members) => members.has(member)));
      const text = list.members.find((member) => open(member) && descriptorFor(form, `${address}[].${member}`).descriptor.type === "string" && descriptorFor(form, `${address}[].${member}`).descriptor.permitted_values === undefined && descriptorFor(form, `${address}[].${member}`).descriptor.credential_input === undefined);
      if (text === undefined) continue;
      const beside = sample(descriptorFor(form, `${address}[].${text}`).descriptor, text);
      const planned = (member, value) => planOf(api, { goal: { operations: [id] }, answers: { [list.ref]: { each: [{ [text]: beside, [member]: value }, { [text]: beside }] } } });
      for (const { member, value } of rules.single.filter((entry) => open(entry.member))) {
        const made = await planned(member, value);
        assert.deepEqual(made.inputs.find((input) => input.ref === `${list.ref}[].${member}`).binding.value, [value, value], `${id} ${address} ${member}`);
        assert.ok(!made.questions.some((question) => question.ref === `${list.ref}[].${member}`), `${id} ${address} ${member}`);
        seen.single += 1;
      }
      for (const { member, values } of rules.several.filter((entry) => open(entry.member))) {
        const question = (await planned(member, values[0])).questions.find((entry) => entry.ref === `${list.ref}[].${member}`);
        assert.deepEqual([question?.note, question?.answer_forms.clarify, question?.answer_forms.values], [undefined, undefined, values], `${id} ${address} ${member}`);
        seen.several += 1;
      }
    }
    for (const list of writtenListEntries(bare)) {
      const address = list.ref.slice("g1/".length);
      for (const [selector, values] of Object.entries(elementRules(id, address).by_value).filter(([member]) => !member.includes("[]."))) {
        const made = await planOf(api, { goal: { operations: [id] }, answers: { [list.ref]: { each: Object.entries(values).map(([value, members]) => ({ [selector]: value, ...Object.fromEntries([...members].map((member) => [member, sample(descriptorFor(form, `${address}[].${member}`).descriptor, member)])) })) } } });
        assert.deepEqual(made.inputs.find((input) => input.ref === `${list.ref}[].${selector}`).binding.value, Object.keys(values), `${id} ${address}`);
        assert.ok(!made.questions.some((question) => question.ref.startsWith(`g1/choice:${address}[]`)), `${id} ${address}`);
        seen.by_value += 1;
      }
    }
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.single >= 100 && seen.several >= 3 && seen.by_value >= 2, JSON.stringify(seen));
});

test("a write planned with nothing for the input that holds its content says so, for every such operation, and says nothing once the content is given", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const content = liveOperations.filter((id) => contractOf(id).method !== "GET" && (valueSourceOf(id).content ?? []).length > 0);
  let noted = 0;
  for (const id of content) {
    const request = { goal: { operations: [id] }, answers: {} };
    const internal = await buildPlan(api.planning, parsePlanRequest(request));
    const plan = await operationHandlers.operation_plan(api, request);
    const notChosen = new Set(internal.inputs.filter((input) => input.state === "not_chosen").map((input) => input.ref));
    for (const entry of valueSourceOf(id).content) {
      const refs = valueSourceOf(id).members.map((member) => `g1/${member.member}`).filter((ref) => ref.startsWith(`g1/${entry.input}`));
      const optional = new Set([...optionalEntries(internal).map((input) => input.ref), ...writtenListEntries(internal).flatMap((list) => list.members.map((member) => `${list.ref}[].${member}`))]);
      const asked = internal.questions.some((question) => (question.answer_forms.one_of ?? []).includes(`g1/${entry.input}`));
      if (asked || !refs.length || inputEntries(internal).some((input) => refs.includes(input.ref) && input.state !== "left_out") || refs.some((ref) => notChosen.has(ref)) || !refs.some((ref) => optional.has(ref))) continue;
      assert.ok((plan.without_content ?? []).includes(`g1/${entry.input}`), `${id} ${entry.input}`);
      assert.ok(plan.without_content.every((ref) => typeof ref === "string"), id);
      noted += 1;
    }
  }
  assert.ok(noted >= 60, `${noted} of ${content.length}`);
});
