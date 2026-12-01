import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";
import { guid } from "./support/generate.mjs";

const all = (said) => ({ from: "person", set: "all", said });

async function inventory(t, operations, answers, routes, need, expected = "completed") {
  const calls = [];
  const api = await corpusRuntime(t, (url) => {
    const path = new URL(url).pathname;
    assert.ok(routes.has(path), path);
    calls.push(path);
    return json(routes.get(path));
  });
  const goal = { operations, need: { said: need } };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true);
  const run = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
  assert.equal(run.status, expected, JSON.stringify(run.stop));
  const read = (step) => settledRun(api, { run_id: run.run_id, read: { step } }, signal);
  return { calls, plan, run, read };
}

for (const reports of [[], [{ id: guid(2), name: "Revenue" }, { id: guid(3), name: "Budget" }]]) {
  test(`the workspace inventory reads pages for ${reports.length} reports and refresh history for its model in one run`, async (t) => {
    const workspace = { id: guid(1), name: "Sales" };
    const model = { id: guid(4), name: "Forecast" };
    const groups = "/v1.0/myorg/groups";
    const root = `${groups}/${workspace.id}`;
    const history = `${root}/datasets/${model.id}/refreshes`;
    const pageReads = reports.map((r) => `${root}/reports/${r.id}/pages`);
    const routes = new Map([
      [groups, { value: [workspace] }], [root + "/reports", { value: reports }], [root + "/datasets", { value: [model] }],
      ...pageReads.map((path, index) => [path, { value: [{ name: "page-" + index, displayName: "Summary", order: 1 }] }]),
      [history, { value: [{ id: 1, requestId: guid(5), status: "Completed", refreshType: "Scheduled", startTime: "2026-11-01T00:00:00Z" }] }],
    ]);
    const named = { from: "person", said: "Sales", match: { name: "Sales" } };
    const { run, calls, read } = await inventory(t, ["power-bi/214", "power-bi/183"], {
      "g1/path_parameters:groupId": named, "g1/path_parameters:reportId": all("every report"),
      "g2/path_parameters:groupId": named, "g2/path_parameters:datasetId": all("every semantic model"),
    }, routes, "In Sales, list the pages in every report and the refresh history for every semantic model");
    assert.deepEqual(run.result.steps.map((step) => [step.step, step.selected]), [["g1", reports.length], ["g2", 1]]);
    assert.deepEqual(calls, [groups, root + "/reports", root + "/datasets", ...pageReads, history]);
    assert.equal((await read("g1")).total, reports.length);
    assert.equal((await read("g2")).total, 1);
    assert.deepEqual(run.items.map((item) => item.set), [...reports.map(() => "g1/path_parameters:reportId"), "g2/path_parameters:datasetId"]);
  });
}

test("tile reads retain the correct workspace and dashboard through three selected lists", async (t) => {
  const root = "/v1.0/myorg/groups";
  const workspaces = [1, 2].map((n) => ({ id: guid(n), name: "Workspace " + n }));
  const routes = new Map([[root, { value: workspaces }]]);
  const reads = workspaces.map((workspace) => {
    const dashboards = `${root}/${workspace.id}/dashboards`;
    const tiles = `${dashboards}/${guid(3)}/tiles`;
    routes.set(dashboards, { value: [{ id: guid(3), displayName: "Dashboard" }] });
    routes.set(tiles, { value: [{ id: guid(4), title: "Tile" }] });
    const read = tiles + "/" + guid(4);
    routes.set(read, { id: guid(4), title: "Tile" });
    return read;
  });
  const { calls, plan, run } = await inventory(t, ["power-bi/146"], {
    "g1/path_parameters:groupId": all("all workspaces"), "g1/path_parameters:dashboardId": all("all dashboards"), "g1/path_parameters:tileId": all("all tiles"),
  }, routes, "Read all tiles in all dashboards across all workspaces");
  assert.equal(plan.set.ancestors.length, 2);
  assert.deepEqual(calls.filter((path) => reads.includes(path)), reads);
  assert.equal(run.item_count, 2);
});


for (const bounded of [false, true]) {
  test(`a cross-workspace model inventory ${bounded ? "applies a covered refresh-history window before reading model details" : "stops when retained history cannot rule out an older failed refresh"}`, async (t) => {
    const root = "/v1.0/myorg/groups";
    const workspaces = [{ id: guid(1), name: "Sales West" }, { id: guid(2), name: "Sales East" }];
    const model = { id: guid(3), name: "Sales" };
    const paths = workspaces.map(({ id }) => root + "/" + id + "/datasets");
    const routes = new Map([[root, { value: workspaces }]]);
    for (const [i, path] of paths.entries()) {
      routes.set(path, { value: [model] });
      routes.set(path + "/" + model.id + "/refreshes", { value: [
        { requestId: guid(4), id: 1, startTime: "2026-11-02T00:00:00Z", refreshType: "Scheduled", status: i ? "Failed" : "Completed" },
        { requestId: guid(5), id: 2, startTime: "2026-10-31T00:00:00Z", refreshType: "Scheduled", status: "Completed" },
      ] });
    }
    const selected = paths[1] + "/" + model.id;
    routes.set(selected, model);
    const said = "every semantic model with a Failed refresh" + (bounded ? " after 2026-11-01" : " in its history");
    const { calls, run } = await inventory(t, ["power-bi/164"], {
      "g1/path_parameters:groupId": all("all workspaces"),
      "g1/path_parameters:datasetId": { from: "person", said, set: { where: { "power-bi/183": { where: { status: "Failed", ...(bounded ? { startTime: { after: "2026-11-01" } } : {}) } } } } },
    }, routes, `Get details for ${said} in all workspaces`, bounded ? "completed" : "stopped");
    if (!bounded) {
      assert.equal(run.stop.reason, "list_incomplete");
      assert.deepEqual(calls, [root, paths[0], paths[0] + "/" + model.id + "/refreshes"]);
      assert.ok(!calls.includes(selected));
      return;
    }
    assert.equal(run.item_count, 1);
    assert.deepEqual(calls, [root, ...paths.flatMap((path) => [path, path + "/" + model.id + "/refreshes"]), selected]);
  });
}

test("Fabric item selection passes the matching folder ID to each workspace's list filter", async (t) => {
  const groups = [1, 2].map((n) => ({ id: guid(n), displayName: "Workspace " + n, type: "Workspace" }));
  const queries = [];
  const api = await corpusRuntime(t, (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/v1/workspaces") return json({ value: groups });
    const index = groups.findIndex(({ id }) => pathname.startsWith("/v1/workspaces/" + id + "/"));
    assert.ok(index >= 0, pathname);
    const folder = { id: guid(10 + index), displayName: "Archive", workspaceId: groups[index].id };
    const item = { id: guid(20 + index), workspaceId: groups[index].id, type: "Report", displayName: "Sales", folderId: folder.id };
    if (pathname.endsWith("/folders")) return json({ value: [folder] });
    if (pathname.endsWith("/items")) {
      queries.push([groups[index].id, searchParams.get("rootFolderId"), searchParams.get("recursive")]);
      return json({ value: [item] });
    }
    assert.ok(pathname.endsWith("/items/" + item.id), pathname);
    return json(item);
  });
  const goal = { operations: ["fabric/350"], need: { said: "Read the items in Archive in every workspace" } };
  const answers = {
    "g1/path_parameters:workspaceId": all("every workspace"),
    "g1/path_parameters:itemId": { from: "person", said: "items in Archive", set: { where: { folderId: { match: { displayName: "Archive" } } } } },
  };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
  const run = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
  assert.equal(run.status, "completed", JSON.stringify(run.stop ?? run.questions));
  assert.equal(run.item_count, 2);
  assert.deepEqual(queries, groups.map((workspace, index) => [workspace.id, guid(10 + index), "false"]));
});
