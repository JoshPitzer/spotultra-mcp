import assert from "node:assert/strict";
import test from "node:test";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { itemRows, settledRun } from "./support/runs.mjs";

const parents = [guid(1), guid(2)];
const plainKey = (records) => records.replace(/^response:/u, "").replace(/\[\]$/u, "");

function repeatable() {
  const found = [];
  for (const id of liveOperations) {
    const source = valueSourceOf(id);
    const list = (source.lists ?? []).length === 1 ? source.lists[0] : undefined;
    const contract = contractOf(id);
    if (contract.method !== "GET" || list === undefined || plainKey(list.records).includes(".")) continue;
    const over = source.members.filter((member) => member.kind === "identity" && member.required && member.member.startsWith("path_parameters:"));
    if (over.length !== 1) continue;
    const route = new RegExp(`^${contract.path.split(/(\{[^}]+\})/u).map((piece) => /^\{/u.test(piece) ? "[^/]+" : piece.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("")}$`, "u");
    found.push({ id, route, parent: `g1/${over[0].member}` });
  }
  return found;
}

function service(state) {
  const generated = fakeService();
  return async (url, init) => {
    const path = decodeURIComponent(new URL(url).pathname);
    if (state.entry !== undefined && state.entry.route.test(path)) {
      state.reads.push(path);
      if (state.refused !== undefined && path.includes(state.refused.parent)) return json({ errorCode: "EntityNotFound", message: "The requested resource could not be found" }, state.refused.status);
    }
    return generated(url, init);
  };
}

async function planned(api, entry, answer) {
  try {
    const made = await answered(api, [entry.id], { set: false, preset: { [entry.parent]: answer } });
    return made.refusal !== undefined || !made.plan.runnable ? undefined : made;
  } catch { return undefined; }
}

test("a read over a set carries on past a parent the service reports as not found and reads the rest, while any other refusal stops it at that parent, for every list that is read under a parent", async (t) => {
  const state = { reads: [] };
  const api = await corpusRuntime(t, service(state));
  let proven = 0;
  for (const entry of repeatable()) {
    Object.assign(state, { entry, refused: undefined, reads: [] });
    const made = await planned(api, entry, { set: "all" });
    if (made === undefined) continue;
    const whole = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    if (whole.status !== "completed" || itemRows(whole)[0]?.records === undefined) continue;
    Object.assign(state, { refused: { parent: parents[0], status: 404 }, reads: [] });
    const gone = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    assert.equal(state.reads.length, 2, `${entry.id}: the parent after the missing one is read`);
    const rows = itemRows(gone);
    assert.deepEqual(rows.map((item) => [item.id, item.outcome]), [[parents[0], "failed"], [parents[1], "completed"]], entry.id);
    assert.equal(rows[1].records.length, 2, entry.id);
    assert.equal(rows[0].records ?? null, null, entry.id);
    assert.deepEqual([gone.status, gone.error?.code], ["failed", "records_failed"], `${entry.id}: ${JSON.stringify(gone.error)}`);
    assert.match(JSON.stringify(gone.items), /404/u, `${entry.id}: the missing parent's reason is stated`);
    assert.deepEqual([gone.result.total, gone.result.read_for], [2, 1], entry.id);
    Object.assign(state, { refused: { parent: parents[0], status: 403 }, reads: [] });
    const denied = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    assert.equal(state.reads.length, 1, `${entry.id}: a refusal that is not a missing parent stops the run`);
    assert.deepEqual([denied.status, denied.error?.code], ["stopped", "failed"], `${entry.id}: ${JSON.stringify(denied.error)}`);
    assert.deepEqual([itemRows(denied).map((item) => [item.id, item.outcome]), denied.counts.records, denied.not_completed], [[[parents[0], "failed"]], { failed: 1, not_sent: 1 }, undefined], `${entry.id}: the parent that was never read is counted and has no entry`);
    const unfinished = await settledRun(api, { run_id: denied.run_id, read: { not_completed: true } }, signal);
    assert.deepEqual(unfinished.not_completed.map((item) => [item.id, item.state]), [[parents[0], "failed"], [parents[1], "not_sent"]], `${entry.id}: read still names the parent that was never read`);
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 100, `${proven} proven`);
});

test("a single read whose parent the service reports as not found still fails as one read", async (t) => {
  const state = { reads: [] };
  const api = await corpusRuntime(t, service(state));
  let proven = 0;
  for (const entry of repeatable()) {
    Object.assign(state, { entry, refused: { parent: parents[0], status: 404 }, reads: [] });
    const made = await planned(api, entry, { id: parents[0] });
    if (made === undefined) continue;
    const run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    assert.deepEqual([run.status, run.error?.code, state.reads.length], ["stopped", "failed", 1], `${entry.id}: ${JSON.stringify(run.error)}`);
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 100, `${proven} proven`);
});
