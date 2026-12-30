import assert from "node:assert/strict";
import { createRunStarter } from "./plan-and-start.mjs";
import { createRunner } from "./runtime.mjs";
import { createRunStore } from "../../dist/src/runs/index.js";
import { readFile } from "node:fs/promises";
import { context, fakeInvoker, planningCorpus } from "../fixtures/chains.mjs";
import { settledRunner } from "./runs.mjs";

export const signal = new AbortController().signal;

const runLimits = JSON.parse(await readFile(new URL("../../config/runs/limits.json", import.meta.url), "utf8"));

export function setup(handlers, now, corpus = planningCorpus(), disk) {
  const invoker = fakeInvoker(handlers);
  const sleeps = [];
  const runner = settledRunner(createRunner({ corpus, invoker, ...(disk ? { disk } : {}), store: createRunStore(now), sleep: async (milliseconds) => { sleeps.push(milliseconds); }, ...(now === undefined ? {} : { now }) }));
  const start = createRunStarter(corpus, runner, context, signal);
  const call = (request, as = context) => runner.handle(request, as, signal);
  return { invoker, runner, start, call, sleeps };
}

export function closingRunner(t, corpus, invoker) {
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  return runner;
}

export async function continuePaused(call, initial, phase) {
  let view = initial;
  for (let count = 0; view.status === "paused" && count < 12; count += 1) {
    if (phase !== undefined) phase(view);
    view = await call({ run_id: initial.run_id, continue: true });
    assert.equal(view.run_id, initial.run_id);
  }
  assert.notEqual(view.status, "paused", JSON.stringify(view.error));
  return view;
}

export async function recordPages(call, run_id, key, total, selector = key) {
  let offset = 0;
  const rows = [];
  do {
    const page = await call({ run_id, read: { [selector]: true, offset, limit: 100 } });
    assert.deepEqual([page.run_id, page.offset, page.total], [run_id, offset, total]);
    assert.ok(page[key].length > 0);
    assert.ok(Buffer.byteLength(JSON.stringify(page[key])) <= runLimits.record_batch.manifest_page_bytes);
    rows.push(...page[key]);
    offset = page.next_offset;
    if (offset != null) assert.equal(offset, rows.length);
  } while (offset != null);
  assert.equal(rows.length, total);
  return rows;
}

export function goal(operations) {
  return { operations };
}

export function writes(invoker, id) {
  return invoker.sent.filter((call) => call.id === id);
}

export function deletedReports(invoker) {
  return writes(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]);
}
