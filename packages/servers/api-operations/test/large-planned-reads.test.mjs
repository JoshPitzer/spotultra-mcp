import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunDisk } from "../dist/src/runs/disk.js";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";
import { settledRun } from "./support/runs.mjs";

const formerLimit = 100_000;

async function inSales(api, operation, member, field) {
  const goal = { operations: [operation], need: { said: "List the contents of the Sales workspace" } };
  const answers = { [member]: { from: "person", said: "Sales workspace", match: { [field]: "Sales" } } };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true);
  return settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
}

for (const scenario of [
  { name: "Sales is record 100,001", count: formerLimit + 1, matches: [formerLimit] },
  { name: "Sales is first and the final full page needs an empty follow-up", count: formerLimit, matches: [0] },
  { name: "a second Sales workspace appears just beyond the former limit", count: formerLimit + 1, matches: [0, formerLimit] },
]) {
  test(`the Power BI lookup reads to the end when ${scenario.name}`, async (t) => {
    const offsets = [];
    const reportPaths = [];
    const api = await corpusRuntime(t, (url, init) => {
      assert.equal(init.method, "GET");
      const path = new URL(url);
      if (path.pathname === "/v1.0/myorg/groups") {
        const skip = Number(path.searchParams.get("$skip"));
        const top = Number(path.searchParams.get("$top"));
        offsets.push(skip);
        return json({ value: Array.from({ length: Math.min(top, scenario.count - skip) }, (_, index) => {
          const row = skip + index;
          return { id: guid(row + 1), name: scenario.matches.includes(row) ? "Sales" : `Workspace ${row}` };
        }) });
      }
      reportPaths.push(path.pathname);
      return json({ value: [{ id: guid(300000), name: "Quarterly sales" }] });
    });
    const result = await inSales(api, "power-bi/198", "g1/path_parameters:groupId", "name");
    assert.equal(offsets.at(-1), formerLimit);
    if (scenario.matches.length > 1) {
      assert.equal(result.status, "needs_answer");
      assert.deepEqual(reportPaths, []);
      return;
    }
    assert.equal(result.status, "completed", JSON.stringify(result.stop));
    assert.deepEqual(reportPaths, [`/v1.0/myorg/groups/${guid(scenario.matches[0] + 1)}/reports`]);
    assert.equal(result.result.total, 1);
  });
}

test("Fabric follows the token after 100,000 records and uses the workspace on the last page", async (t) => {
  const pageSize = 1000;
  const pageStarts = [];
  const itemPaths = [];
  const api = await corpusRuntime(t, (url, init) => {
    assert.equal(init.method, "GET");
    const path = new URL(url);
    if (path.pathname === "/v1/workspaces") {
      const start = Number(path.searchParams.get("continuationToken") ?? 0);
      pageStarts.push(start);
      if (start === formerLimit) return json({ value: [{ id: guid(start + 1), displayName: "Sales", type: "Workspace" }] });
      return json({ value: Array.from({ length: pageSize }, (_, index) => ({
        id: guid(start + index + 1), displayName: `Workspace ${start + index}`, type: "Workspace",
      })), continuationToken: String(start + pageSize) });
    }
    itemPaths.push(path.pathname);
    return json({ value: [{ id: guid(300000), displayName: "Quarterly sales", type: "Report", workspaceId: guid(formerLimit + 1) }] });
  });
  const result = await inSales(api, "fabric/343", "g1/path_parameters:workspaceId", "displayName");
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  assert.deepEqual(pageStarts, Array.from({ length: formerLimit / pageSize + 1 }, (_, index) => index * pageSize));
  assert.deepEqual(itemPaths, [`/v1/workspaces/${guid(formerLimit + 1)}/items`]);
  assert.equal(result.result.total, 1);
});

for (const scenario of ["unique", "duplicate on the last page", "last page refused"]) {
  test(`a planned Fabric lookup passes 128 MiB in one run when the match is ${scenario}`, async (t) => {
    const count = 34000;
    const size = 1000;
    const description = "x".repeat(4096);
    const runsRoot = await mkdtemp(join(tmpdir(), "planned-read-bytes-"));
    t.after(() => rm(runsRoot, { recursive: true, force: true }));
    const itemPaths = [];
    let pages = 0;
    let bytes = 0;
    const api = await corpusRuntime(t, (address, init) => {
      assert.equal(init.method, "GET");
      const url = new URL(address);
      if (url.pathname !== "/v1/workspaces") {
        itemPaths.push(url.pathname);
        return json({ value: [{ id: guid(count + 1), displayName: "Quarterly sales", type: "Report", workspaceId: guid(1) }] });
      }
      const start = Number(url.searchParams.get("continuationToken") ?? 0);
      assert.equal(start, pages++ * size);
      const end = start + size;
      assert.ok(end <= count);
      if (end === count && scenario === "last page refused") return json({ errorCode: "PermissionDenied" }, 403);
      const page = { value: Array.from({ length: size }, (_, i) => ({
        id: guid(start + i + 1),
        displayName: start + i === 0 || scenario === "duplicate on the last page" && start + i + 1 === count ? "Sales" : "Workspace " + (start + i + 1),
        type: "Workspace", description,
      })), ...(end < count ? { continuationToken: String(end) } : {}) };
      bytes += Buffer.byteLength(JSON.stringify(page));
      return json(page);
    }, { runs_root: runsRoot });
    const goal = { operations: ["fabric/343"], need: { said: "List the contents of the Sales workspace" } };
    const answers = { "g1/path_parameters:workspaceId": { from: "person", said: "Sales workspace", match: { displayName: "Sales" } } };
    const plan = await operationHandlers.operation_plan(api, { goal, answers });
    assert.equal(plan.runnable, true);
    const result = await operationHandlers.operation_run(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
    assert.equal(pages, count / size);
    assert.ok(bytes > 128 * 1024 * 1024);
    if (scenario === "unique") {
      assert.equal(result.status, "completed", JSON.stringify(result.stop));
      assert.equal(result.result.total, 1);
      assert.deepEqual(itemPaths, [`/v1/workspaces/${guid(1)}/items`]);
      const saved = await createRunDisk(runsRoot).load(result.run_id);
      const inventory = saved.reads.find((entry) => entry.read.records.length === count);
      assert.equal(inventory.read.complete, true);
      assert.equal(inventory.read.records.at(-1).id, guid(count));
      assert.equal(inventory.read.records.at(-1).description, description);
    } else {
      assert.deepEqual(itemPaths, []);
      if (scenario === "duplicate on the last page") {
        assert.equal(result.status, "needs_answer");
      } else {
        assert.equal(result.status, "stopped");
        assert.equal(result.stop.reason, "list_incomplete");
        assert.equal(result.stop.facts.stop_reason, "page_refused");
      }
    }
  });
}
