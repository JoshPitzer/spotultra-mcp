import assert from "node:assert/strict";
import test from "node:test";
import { sharedRuntime, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, liveOperations } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { settledRun, writeRows } from "./support/runs.mjs";
import { readFile } from "node:fs/promises";

const missingRequired = JSON.parse(await readFile(new URL("../config/runs/texts.json", import.meta.url), "utf8")).compose_violations.missing_required.at(-1);

const calls = [];
const api = await sharedRuntime(fakeService(calls, { settle: true }));
const writes = liveOperations.filter((id) => api.catalog.entry(id).effect === "write");
const kinds = (id) => contractOf(id).response.variants.map((variant) => variant.lifecycle.kind);
const tally = {};
const count = (key) => { tally[key] = (tally[key] ?? 0) + 1; };
const broken = [];
const unsettled = [];
const ended = {};
let confirmations = 0;
let accepted = 0;

async function carryOut(id, run) {
  calls.length = 0;
  const requests = run.confirmation.requests ?? writeRows(run).length;
  let done;
  try { done = await settledRun(api, { run_id: run.run_id, confirm: run.confirmation.digest }, signal); }
  catch (error) { unsettled.push(`${id}: confirm threw ${error.code ?? ""} ${error.message}`); return; }
  const method = contractOf(id).method;
  const sent = calls.filter((call) => call.id === id && call.method === method).length;
  if (sent > requests) unsettled.push(`${id}: ${sent} requests sent for ${requests} confirmed`);
  const how = done.status + (done.error === undefined ? "" : ` ${done.error.code}`);
  ended[how] = (ended[how] ?? 0) + 1;
  if (kinds(id).includes("accepted_untrackable") && !kinds(id).includes("terminal")) {
    accepted += 1;
    if (done.status !== "completed") unsettled.push(`${id}: an accepted write ended ${done.status} ${JSON.stringify(done.error)}`);
    const records = done.counts?.records ?? { accepted: done.outcome?.outcomes.g1 === "accepted" ? 1 : 0 };
    if (records.accepted !== requests) unsettled.push(`${id}: ${JSON.stringify(records)} for ${requests} accepted requests`);
  } else if (done.status !== "completed" && done.status !== "needs_confirmation" && !["failed", "in_progress", "uncertain", "refused"].includes(done.error?.code)) {
    unsettled.push(`${id}: ended ${done.status} ${JSON.stringify(done.error)}`);
  }
}

test("every write, answered with generated values, either says why it cannot run or reaches its confirmation through the real executor; a runnable plan never lacks a required input or holds a value it cannot place", async () => {
  for (const id of writes) {
    let made;
    try { made = await answered(api, [id]); }
    catch (error) { broken.push(`${id}: planning threw ${error.code ?? ""} ${error.message}`); continue; }
    if (made.refusal !== undefined) { count(`refused ${made.refusal.code}`); continue; }
    if (!made.plan.runnable) {
      const why = made.plan.blocked[0]?.detail ?? made.plan.questions[0]?.ask;
      if (typeof why !== "string" || why.length === 0) broken.push(`${id}: not runnable and says nothing`);
      count(made.plan.blocked.length ? "blocked" : "question left");
      continue;
    }
    let run;
    try { run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal); }
    catch (error) { broken.push(`${id}: run threw ${error.code ?? ""} ${error.message}`); continue; }
    if (run.status === "needs_confirmation") { confirmations += 1; count("confirmation"); await carryOut(id, run); continue; }
    const reason = run.error?.code ?? run.status;
    if (reason === "value_unplaceable") broken.push(`${id}: the plan was runnable and the run could not place a value: ${run.error.message}`);
    if (reason === "compose_refused" && run.error.message.includes(missingRequired)) broken.push(`${id}: the plan was runnable and the request lacks a required input: ${run.error.message}`);
    if (typeof run.error?.message !== "string" && run.questions === undefined && run.status !== "completed") broken.push(`${id}: stopped without a reason`);
    count(`ended ${reason}`);
  }
  assert.deepEqual(broken, []);
  assert.ok(confirmations >= 550, JSON.stringify(tally));
  assert.ok(confirmations / writes.length > 0.8, JSON.stringify(tally));
});

test("every confirmation the sweep reached was carried out through the real executor: no request was sent more often than confirmed, and the run ended settled, accepted writes included", (t) => {
  assert.deepEqual(unsettled, []);
  assert.ok(accepted >= 3, `accepted writes carried out: ${accepted}`);
  assert.ok((ended.completed ?? 0) > confirmations * 0.8, JSON.stringify(ended));
  t.diagnostic(JSON.stringify({ writes: writes.length, confirmations, accepted, ended, tally }));
});
