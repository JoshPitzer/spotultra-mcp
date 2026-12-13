import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { buildPlan, parsePlanRequest, planView } from "../dist/src/planning/index.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { answered, descriptorFor } from "./support/driver.mjs";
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
  const counts = { operations: 0, lists: 0, planned: 0, confirmed: 0, with_file: 0, refused: {} };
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
          if (found === undefined) continue;
          const value = sample(found.descriptor, member.split(".").at(-1));
          if (value !== null && typeof value === "object") continue;
          setDotted(element, member, value);
        }
        return element;
      });
      if (elements.some((element) => Object.keys(element).length === 0)) continue;
      let made;
      try { made = await answered(api, [id], { set: false, preset: { [list.ref]: { each: elements } } }); }
      catch (error) { counts.refused[error.code] = (counts.refused[error.code] ?? 0) + 1; assert.equal(error.code, "answer_form_invalid", `${id} ${list.ref}: ${error.code} ${error.message}`); continue; }
      if (made.refusal !== undefined) { counts.refused[made.refusal.code] = (counts.refused[made.refusal.code] ?? 0) + 1; continue; }
      counts.planned += 1;
      const first = list.members.find((member) => Object.hasOwn(elements[0], member.split(".")[0]));
      const bound = inputEntries(made.plan).find((input) => input.ref === `${list.ref}[].${first}`);
      assert.ok(bound?.binding?.kind === "value" && Array.isArray(bound.binding.value) && bound.binding.value.length === 2 || bound?.binding?.kind === "files" && bound.binding.paths.length === 2, `${id} ${list.ref}: ${JSON.stringify(bound)}`);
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
      }
      counts.confirmed += 1;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.lists >= 60 && counts.planned >= 40 && counts.confirmed >= 25 && counts.with_file >= 10, JSON.stringify(counts));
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
      const optional = new Set(optionalEntries(internal).map((input) => input.ref));
      if (!refs.length || inputEntries(internal).some((input) => refs.includes(input.ref)) || refs.some((ref) => notChosen.has(ref)) || !refs.some((ref) => optional.has(ref))) continue;
      assert.ok((plan.without_content ?? []).includes(`g1/${entry.input}`), `${id} ${entry.input}`);
      assert.ok(plan.without_content.every((ref) => typeof ref === "string"), id);
      noted += 1;
    }
  }
  assert.ok(noted >= 60, `${noted} of ${content.length}`);
});
