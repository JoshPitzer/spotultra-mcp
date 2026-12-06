import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";

const limits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
const size = limits.offset_page_size;
const goal = { operations: ["power-bi/7"] };
const answers = { "g1/list": { set: { where: { name: { starts_with: "App" } } } } };
const app = (index) => ({ id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, name: `App ${index}`, publishedBy: "someone" });

test("an offset list whose contract takes no skip of 0 is read from its first page without one, and later pages skip what was read", async (t) => {
  const asked = [];
  const api = await corpusRuntime(t, async (address) => {
    const url = new URL(address);
    asked.push(Object.fromEntries(url.searchParams));
    const skip = Number(url.searchParams.get("$skip") ?? 0);
    const count = skip === 0 ? size : 1;
    return json({ value: Array.from({ length: count }, (_, at) => app(skip + at)) });
  });
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]).slice(0, 300));
  const run = await settledRun(api, { plan_sha256: plan.plan_sha256, goal, answers }, signal);
  assert.equal(run.status, "completed", JSON.stringify(run.stop));
  assert.equal(run.result.total, size + 1);
  assert.equal(asked.length, 2);
  assert.equal(asked[0].$skip, undefined);
  assert.equal(asked[1].$skip, String(size));
});
