import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { answered, descriptorFor } from "./support/driver.mjs";
import { inputEntries, planOf, writtenListEntries } from "./support/plan-groups.mjs";
import { contractOf, liveOperations, sample, setDotted, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { settledRun } from "./support/runs.mjs";
import { expandedForm } from "./support/form-replies.mjs";
import texts from "../config/runs/texts.json" with { type: "json" };

const writes = liveOperations.filter((id) => contractOf(id).method !== "GET" && valueSourceOf(id).members.some((member) => member.member.startsWith("body:") && member.member.includes("[].")));
const missing = texts.compose_violations.missing_required.at(-1);

test("a row of a body list that leaves out a member its contract requires is asked for or refused by the plan with the member named, unless the plan fills that member itself, where every member of the row is a stated value or a file; and a plan that is runnable is never stopped by the run for a missing value, for every such list", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "plan-rehearsal-"));
  const files = join(root, "files");
  await mkdir(files);
  await writeFile(join(files, "part.txt"), "a part");
  t.after(() => rm(root, { recursive: true, force: true }));
  const api = await corpusRuntime(t, fakeService([]), { files_root: files });
  const counts = { lists: 0, refused: 0, asked: 0, filled: 0, other: 0, whole: 0, stood: 0 };
  for (const id of writes) {
    const bare = await planOf(api, { goal: { operations: [id] }, answers: {} });
    const offered = writtenListEntries(bare);
    if (offered.length === 0) continue;
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    for (const list of offered) {
      const address = list.ref.slice("g1/".length);
      const element = {};
      const required = [];
      for (const member of list.members) {
        const found = descriptorFor(form, `${address}[].${member}`);
        if (found === undefined || member.includes("[]") || member.includes(".")) continue;
        if ((list.files ?? []).includes(member)) element[member] = { file: "part.txt" };
        else {
          const value = sample(found.descriptor, member);
          if (value === null || typeof value === "object") continue;
          setDotted(element, member, value);
        }
        if (found.descriptor.required === true) required.push(member);
      }
      if (required.length === 0 || Object.keys(element).length < 2) continue;
      let whole;
      try { whole = await answered(api, [id], { set: false, preset: { [list.ref]: { each: [element] } } }); }
      catch { continue; }
      if (whole.refusal !== undefined || !whole.plan.runnable) continue;
      if (inputEntries(whole.plan).some((input) => input.ref.startsWith(`${list.ref}[]`) && !["value", "file", "files"].includes(input.binding?.kind))) { counts.stood += 1; continue; }
      counts.lists += 1;
      const run = await settledRun(api, { goal: whole.goal, answers: whole.answers }, signal);
      assert.ok(run.error?.code !== "compose_refused" || !run.error.message.includes(missing), `${id} ${list.ref}: ${run.error?.message}`);
      counts.whole += 1;
      for (const member of required) {
        const { [member]: _left, ...short } = element;
        let plan;
        try { plan = await planOf(api, { goal: whole.goal, answers: { ...whole.answers, [list.ref]: { each: [short] } } }); }
        catch (error) {
          assert.equal(error.code, "answer_form_invalid", `${id} ${list.ref} without ${member}: ${error.code} ${error.message}`);
          if (!error.message.includes(missing)) { counts.other += 1; continue; }
          assert.ok(error.message.includes(member), `${id} ${list.ref} without ${member}: ${error.message}`);
          counts.refused += 1;
          continue;
        }
        if (!plan.runnable) { counts.asked += 1; continue; }
        const filled = await settledRun(api, { goal: whole.goal, answers: { ...whole.answers, [list.ref]: { each: [short] } } }, signal);
        assert.ok(filled.error?.code !== "compose_refused" || !filled.error.message.includes(missing), `${id} ${list.ref} without ${member}: a runnable plan is not stopped by the run for a missing value: ${filled.error?.message}`);
        counts.filled += 1;
      }
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.lists >= 20 && counts.refused >= 20, JSON.stringify(counts));
});
