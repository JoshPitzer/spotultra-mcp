import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";
import { settledRun } from "./support/runs.mjs";

for (const withFolder of [false, true]) {
  test(`nested bulk selection batches the exact reports by workspace with ${withFolder ? "a scoped named folder" : "the workspace root"}`, async (t) => {
    const workspaces = ["Finance East", "Finance West", "Finance Empty", "Marketing"].map((displayName, i) => ({ id: guid(i + 1), displayName, type: "Workspace" }));
    const records = [51, 2, 0, 1].map((count, index) => Array.from({ length: count }, (_, i) => ({
      id: guid(100 + index * 100 + i), displayName: "FY25 report " + i, workspaceId: workspaces[index].id, type: "Report",
    })));
    const sent = [];
    const lookups = [];
    const api = await corpusRuntime(t, (address, init) => {
      const path = new URL(address).pathname;
      if (path === "/v1/workspaces") return json({ value: workspaces });
      const [, , , workspaceId, resource] = path.split("/");
      const i = workspaces.findIndex((workspace) => workspace.id === workspaceId);
      assert.ok(i >= 0 && i < 3, path);
      if (init.method === "POST") {
        assert.equal(path, "/v1/workspaces/" + workspaceId + "/items/bulkMove");
        sent.push({ workspaceId, ...JSON.parse(init.body) });
        return json({ value: [] });
      }
      if (resource === "folders") {
        lookups.push(workspaceId);
        return json({ value: [{ workspaceId, id: guid(60 + i), displayName: "Archive" }] });
      }
      assert.equal(resource, "items");
      return json({ value: [...records[i], { workspaceId, id: guid(90 + i), type: "Report", displayName: "FY24 report" }] });
    });
    const said = "In every Finance workspace move the FY25 reports " + (withFolder ? "to its Archive folder" : "to its root");
    const goal = { operations: ["fabric/347"], need: { said } };
    const answers = {
      "g1/path_parameters:workspaceId": { from: "person", said, set: { where: { displayName: { starts_with: "Finance" } } } },
      "g1/body:items": { from: "person", said, set: { where: { type: "Report", displayName: { starts_with: "FY25" } } } },
      ...(withFolder ? { "g1/body:targetFolderId": { from: "person", said, match: { displayName: "Archive" } } } : {}),
    };
    const plan = await operationHandlers.operation_plan(api, { goal, answers });
    assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
    assert.equal(plan.set.read_for_each_record_of, "g1/path_parameters:workspaceId");
    const reviewed = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
    assert.equal(reviewed.status, "needs_confirmation", JSON.stringify([reviewed.stop, reviewed.questions]));
    assert.deepEqual(sent, []);
    const done = await settledRun(api, { run_id: reviewed.run_id, confirm: reviewed.confirmation.digest }, signal);
    assert.equal(done.status, "completed", JSON.stringify([done.stop, done.questions]));
    const request = (i, items) => ({ workspaceId: workspaces[i].id, items: items.map((item) => item.id), ...(withFolder ? { targetFolderId: guid(60 + i) } : {}) });
    assert.deepEqual(sent, [request(0, records[0].slice(0, 50)), request(0, records[0].slice(50)), request(1, records[1])]);
    if (withFolder) assert.ok(lookups.includes(workspaces[0].id) && lookups.includes(workspaces[1].id));
    await settledRun(api, { run_id: reviewed.run_id, status: true }, signal);
    assert.equal(sent.length, 3);
  });
}

for (const missing of [false, true]) {
  test(`two independent clone selections ${missing ? "reject a missing pair endpoint" : "send only the report and destination pairs the user chose"}`, async (t) => {
    const groups = ["Source", "East", "West"].map((name, i) => ({ id: guid(i + 1), name }));
    const reports = ["Sales", "Costs"].map((name, i) => ({ id: guid(10 + i), name }));
    const sent = [];
    const api = await corpusRuntime(t, (address, init) => {
      const url = new URL(address);
      if (url.pathname.endsWith("/groups")) return json({ value: groups });
      if (url.pathname.endsWith("/reports")) return json({ value: reports });
      if (url.pathname.endsWith("/Clone") && init.method === "POST") {
        const args = JSON.parse(init.body);
        sent.push([url.pathname.split("/").at(-2), args.targetWorkspaceId]);
        return json({ id: guid(50 + sent.length), name: args.name, webUrl: "https://example.test/report", embedUrl: "https://example.test/embed", datasetId: guid(70) });
      }
      assert.fail(url.pathname);
    });
    const said = "Clone Sales to West and Costs to " + (missing ? "Missing" : "East") + " from Source, using Copy as the new name";
    const goal = { operations: ["power-bi/202"], need: { said } };
    const answers = {
      "g1/path_parameters:groupId": { from: "person", said, match: { name: "Source" } },
      "g1/path_parameters:reportId": { from: "person", said, set: "all" },
      "g1/body:targetWorkspaceId": { from: "person", said, set: "all" },
      "g1/body:name": { from: "person", said, value: "Copy" },
    };
    const ambiguous = await operationHandlers.operation_plan(api, { goal, answers });
    const question = ambiguous.questions.find((entry) => entry.answer_forms.value?.pairs);
    assert.ok(question, JSON.stringify(ambiguous.questions));
    assert.equal(ambiguous.runnable, false);
    answers[question.ref] = { from: "person", said, value: [{ parent: "Sales", child: "West" }, { parent: "Costs", child: missing ? "Missing" : "East" }] };
    const plan = await operationHandlers.operation_plan(api, { goal, answers });
    assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
    const review = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
    assert.deepEqual(sent, []);
    if (missing) {
      assert.equal(review.stop?.reason, "relationship_unresolved", JSON.stringify(review.stop));
      assert.equal(review.confirmation, undefined);
      return;
    }
    assert.equal(review.status, "needs_confirmation", JSON.stringify(review.stop));
    const done = await settledRun(api, { run_id: review.run_id, confirm: review.confirmation.digest }, signal);
    assert.equal(done.status, "completed", JSON.stringify(done.stop));
    assert.deepEqual(sent, [[reports[0].id, groups[2].id], [reports[1].id, groups[1].id]]);
  });
}

for (const count of [3, 51]) {
  test(`a single token request with ${count} models and two reports respects the declared limit`, async (t) => {
    const sent = [];
    const workspace = { id: guid(1), name: "Finance" };
    const models = Array.from({ length: count }, (_, i) => ({ id: guid(100 + i), name: "Model " + i }));
    const reports = [20, 21].map((i) => ({ id: guid(i), name: "Report " + i }));
    const api = await corpusRuntime(t, (address, init) => {
      const path = new URL(address).pathname;
      if (path.endsWith("/groups")) return json({ value: [workspace] });
      if (path.endsWith("/datasets")) return json({ value: models });
      if (path.endsWith("/reports")) return json({ value: reports });
      assert.ok(path.endsWith("/GenerateToken"));
      sent.push(JSON.parse(init.body));
      return json({ token: "test-value", tokenId: guid(80), expiration: "2030-01-01T00:00:00Z" });
    });
    const said = "Generate one token for all Finance reports and models";
    const goal = { operations: ["power-bi/4"], need: { said } };
    const selections = ["g1/body:datasets[].id", "g1/body:reports[].id"];
    const answers = {};
    for (const ref of selections) {
      answers[ref] = { from: "person", said, set: "all" };
      answers[ref + "/path_parameters:groupId"] = { from: "person", said, match: { name: "Finance" } };
    }
    const plan = await operationHandlers.operation_plan(api, { goal, answers });
    assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
    assert.deepEqual(plan.set.collections, selections);
    let view = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
    if (count > 50) {
      assert.equal(view.stop?.reason, "element_limit", JSON.stringify(view.stop));
      assert.deepEqual(sent, []);
      assert.equal(view.confirmation, undefined);
      return;
    }
    if (view.status === "needs_confirmation") {
      assert.deepEqual(sent, []);
      view = await settledRun(api, { run_id: view.run_id, confirm: view.confirmation.digest }, signal);
    }
    assert.equal(view.status, "completed", JSON.stringify(view.stop));
    assert.deepEqual(sent, [{ datasets: models.map(({ id }) => ({ id })), reports: reports.map(({ id }) => ({ id })) }]);
  });
}

test("a selection on a lookup input resolves the named report separately in each workspace", async (t) => {
  const workspaces = ["East", "West"].map((name, i) => ({ id: guid(i + 1), name }));
  const sent = [];
  const api = await corpusRuntime(t, (address, init) => {
    const path = new URL(address).pathname;
    if (path.endsWith("/groups")) return json({ value: workspaces });
    const i = workspaces.findIndex((space) => path.includes(space.id));
    if (path.endsWith("/reports") && i >= 0) return json({ value: [{ id: guid(10 + i), name: "Sales" }] });
    assert.ok(path.endsWith("/GenerateToken"), path);
    sent.push(JSON.parse(init.body));
    return json({ token: "test-value", tokenId: guid(80), expiration: "2030-01-01T00:00:00Z" });
  });
  const said = "Generate a token for the Sales report in each workspace";
  const goal = { operations: ["power-bi/4"], need: { said } };
  const report = "g1/body:reports[].id";
  const answers = {
    [report]: { from: "person", said, match: { name: "Sales" } },
    [report + "/path_parameters:groupId"]: { from: "person", said, set: "all" },
  };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
  let view = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
  if (view.status === "needs_confirmation") view = await settledRun(api, { run_id: view.run_id, confirm: view.confirmation.digest }, signal);
  assert.equal(view.status, "completed", JSON.stringify(view.stop ?? view.questions));
  assert.deepEqual(sent, [10, 11].map((i) => ({ reports: [{ id: guid(i) }] })));
});

test("pairing two earlier independent selections leaves both original inventories intact", async (t) => {
  const groups = ["Source", "East", "West"].map((name, i) => ({ id: guid(i + 1), name }));
  const reports = ["Sales", "Costs"].map((name, i) => ({ id: guid(10 + i), name, datasetId: guid(30 + i), webUrl: "https://example.test/report", embedUrl: "https://example.test/embed" }));
  const sent = [];
  const details = [];
  const seenGroups = new Set();
  const api = await corpusRuntime(t, (address, init) => {
    const path = new URL(address).pathname;
    if (path.endsWith("/groups")) return json({ value: groups });
    if (path.endsWith("/reports")) {
      const workspace = path.split("/").at(-2);
      seenGroups.add(workspace);
      return json({ value: workspace === groups[0].id ? reports : [] });
    }
    if (path.endsWith("/Clone")) {
      sent.push([path.split("/").at(-2), JSON.parse(init.body).targetWorkspaceId]);
      return json({ ...reports[0], id: guid(100 + sent.length) });
    }
    const report = reports.find(({ id }) => path.endsWith("/" + id));
    assert.ok(report, path);
    details.push(report.id);
    return json(report);
  });
  const said = "Read the Source reports and inventory every workspace, then clone Sales to West and Costs to East, each named Copy";
  const goal = { operations: ["power-bi/201", "power-bi/198", "power-bi/202"], need: { said } };
  const answers = {
    "g1/path_parameters:groupId": { from: "person", said, match: { name: "Source" } },
    "g1/path_parameters:reportId": { from: "person", said, set: "all" },
    "g2/path_parameters:groupId": { from: "person", said, set: "all" },
    "g3/path_parameters:groupId": { from: "person", said, same_as: "g1/path_parameters:groupId" },
    "g3/path_parameters:reportId": { from: "person", said, same_as: "g1/path_parameters:reportId" },
    "g3/body:targetWorkspaceId": { from: "person", said, same_as: "g2/path_parameters:groupId" },
    "g3/body:name": { from: "person", said, value: "Copy" },
  };
  const prompt = await operationHandlers.operation_plan(api, { goal, answers });
  const question = prompt.questions.find((entry) => entry.answer_forms.value?.pairs);
  assert.ok(question);
  answers[question.ref] = { from: "person", said, value: [{ parent: "Sales", child: "West" }, { parent: "Costs", child: "East" }] };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
  const reviewed = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
  assert.equal(reviewed.status, "needs_confirmation", JSON.stringify(reviewed.stop));
  assert.deepEqual(details, reports.map(({ id }) => id));
  assert.deepEqual(seenGroups, new Set(groups.map(({ id }) => id)));
  assert.deepEqual(sent, []);
  const done = await settledRun(api, { run_id: reviewed.run_id, confirm: reviewed.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(sent, [[reports[0].id, groups[2].id], [reports[1].id, groups[1].id]]);
});

test("reusing a workspace-owned report under a conflicting workspace stops before write approval", async (t) => {
  const groups = ["West", "East"].map((name, i) => ({ id: guid(i + 1), name }));
  const report = { id: guid(10), name: "Sales", datasetId: guid(30), webUrl: "https://example.test/report", embedUrl: "https://example.test/embed" };
  const api = await corpusRuntime(t, (address, init) => {
    assert.equal(init.method, "GET");
    const path = new URL(address).pathname;
    if (path.endsWith("/groups")) return json({ value: groups });
    if (path.endsWith("/reports")) return json({ value: [report] });
    assert.ok(path.endsWith("/" + report.id), path);
    return json(report);
  });
  const said = "Read West reports and use those same reports with East as the source workspace for a clone named Copy";
  const goal = { operations: ["power-bi/201", "power-bi/202"], need: { said } };
  const answers = {
    "g1/path_parameters:groupId": { from: "person", said, match: { name: "West" } },
    "g1/path_parameters:reportId": { from: "person", said, set: "all" },
    "g2/path_parameters:groupId": { from: "person", said, match: { name: "East" } },
    "g2/path_parameters:reportId": { from: "person", said, same_as: "g1/path_parameters:reportId" },
    "g2/body:name": { from: "person", said, value: "Copy" },
  };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true);
  const result = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
  assert.equal(result.status, "stopped");
  assert.equal(result.stop?.reason, "selection_scope_mismatch");
  assert.equal(result.confirmation, undefined);
});
