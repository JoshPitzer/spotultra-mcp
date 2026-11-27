import assert from "node:assert/strict";
import test from "node:test";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, liveOperations } from "./support/generate.mjs";
import { settledRun } from "./support/runs.mjs";
import { fakeService } from "./support/service.mjs";

const keyOf = new Map(liveOperations.map((id) => [`${contractOf(id).plane}/${contractOf(id).spotultra_id}`, id]));
const followed = liveOperations.flatMap((id) => {
  const contract = contractOf(id);
  const variant = contract.response.variants.find((entry) => entry.lifecycle.read?.target === undefined && entry.lifecycle.read?.bindings.some((binding) => binding.from.startsWith("response:")) && entry.lifecycle.read.completion.path.startsWith("response:"));
  return contract.method === "POST" && variant !== undefined ? [{ id, variant, read: contractOf(keyOf.get(`${variant.lifecycle.read.plane}/${variant.lifecycle.read.spotultra_id}`)) }] : [];
});

test("continue on a run paused by a failed status read resumes with that read, never with the write", async (t) => {
  const { id, variant, read } = followed[0];
  const lifecycle = variant.lifecycle.read;
  const member = lifecycle.completion.path.slice(lifecycle.completion.path.indexOf(":") + 1);
  const from = lifecycle.bindings.find((binding) => binding.from.startsWith("response:")).from;
  const handle = from.slice(from.indexOf(":") + 1);
  const pattern = new RegExp(`^${read.path.replace(/\{[^}]+\}/gu, "[^/]+")}$`, "u");
  const calls = [];
  const fake = fakeService([], { settle: true });
  const statuses = [500];
  const api = await corpusRuntime(t, async (url, init) => {
    const target = new URL(url);
    if (init.method === "POST") { calls.push(init.method); return json({ [handle]: "00000000-0000-0000-0000-00000000000a", [member]: lifecycle.completion.pending_values[0] }, variant.status); }
    if (init.method === read.method && pattern.test(decodeURIComponent(target.pathname))) {
      const status = statuses.shift() ?? 200;
      calls.push(`${init.method} ${status}`);
      return status === 200 ? json({ [member]: lifecycle.completion.succeeded_values[0] }, 200) : json({ error: { code: "ServiceUnavailable" } }, status);
    }
    return fake(url, init);
  });
  const made = await answered(api, [id], { set: false });
  const pending = await settledRun(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
  const paused = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(paused.status, "paused", JSON.stringify(paused.stop));
  const after = await settledRun(api, { run_id: pending.run_id, continue: true }, signal);
  assert.notEqual(after.status, "failed", JSON.stringify(after.stop));
  assert.deepEqual(calls.slice(0, 3), ["POST", `${read.method} 500`, `${read.method} 200`], id);
});
