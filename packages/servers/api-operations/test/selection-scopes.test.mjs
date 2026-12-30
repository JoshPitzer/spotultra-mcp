import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { guid } from "./support/builders.mjs";
import { settledRun } from "./support/runs.mjs";
import { enumOf, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { planOf, questionsOf } from "./support/plan-groups.mjs";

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
    const goal = { operations: ["fabric/347"] };
    const answers = {
      "g1/path_parameters:workspaceId": { set: { where: { displayName: { starts_with: "Finance" } } } },
      "g1/body:items": { set: { where: { type: "Report", displayName: { starts_with: "FY25" } } } },
      ...(withFolder ? { "g1/body:targetFolderId": { match: { displayName: "Archive" } } } : {}),
    };
    const plan = await operationHandlers.operation_plan(api, { goal, answers });
    assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
    assert.equal((await planOf(api, { goal, answers })).set.outer, "g1/path_parameters:workspaceId");
    const reviewed = await settledRun(api, { goal, answers}, signal);
    assert.equal(reviewed.status, "needs_confirmation", JSON.stringify([reviewed.error, reviewed.questions]));
    assert.deepEqual(sent, []);
    const done = await settledRun(api, { run_id: reviewed.run_id, confirm: reviewed.confirmation.digest }, signal);
    assert.equal(done.status, "completed", JSON.stringify([done.error, done.questions]));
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
    const goal = { operations: ["power-bi/202"] };
    const answers = {
      "g1/path_parameters:groupId": { match: { name: "Source" } },
      "g1/path_parameters:reportId": { set: "all" },
      "g1/body:targetWorkspaceId": { set: "all" },
      "g1/body:name": { value: "Copy" },
    };
    const ambiguous = await operationHandlers.operation_plan(api, { goal, answers });
    const question = questionsOf(ambiguous).find((entry) => entry.form.value?.pairs);
    assert.ok(question, JSON.stringify(ambiguous.questions));
    assert.equal(ambiguous.runnable, false);
    answers[question.ref] = { value: [{ parent: "Sales", child: "West" }, { parent: "Costs", child: missing ? "Missing" : "East" }] };
    const plan = await operationHandlers.operation_plan(api, { goal, answers });
    assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
    const review = await settledRun(api, { goal, answers}, signal);
    assert.deepEqual(sent, []);
    if (missing) {
      assert.equal(review.error?.code, "relationship_unresolved", JSON.stringify(review.error));
      assert.equal(review.confirmation, undefined);
      return;
    }
    assert.equal(review.status, "needs_confirmation", JSON.stringify(review.error));
    const done = await settledRun(api, { run_id: review.run_id, confirm: review.confirmation.digest }, signal);
    assert.equal(done.status, "completed", JSON.stringify(done.error));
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
    const goal = { operations: ["power-bi/4"] };
    const selections = ["g1/body:datasets[].id", "g1/body:reports[].id"];
    const answers = {};
    for (const ref of selections) {
      answers[ref] = { set: "all" };
      answers[ref + "/path_parameters:groupId"] = { match: { name: "Finance" } };
    }
    const plan = await operationHandlers.operation_plan(api, { goal, answers });
    assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
    assert.deepEqual((await planOf(api, { goal, answers })).set.collections, selections);
    let view = await settledRun(api, { goal, answers}, signal);
    if (count > 50) {
      assert.equal(view.error?.code, "element_limit", JSON.stringify(view.error));
      assert.deepEqual(sent, []);
      assert.equal(view.confirmation, undefined);
      return;
    }
    if (view.status === "needs_confirmation") {
      assert.deepEqual(sent, []);
      view = await settledRun(api, { run_id: view.run_id, confirm: view.confirmation.digest }, signal);
    }
    assert.equal(view.status, "completed", JSON.stringify(view.error));
    assert.deepEqual(sent, [{ datasets: models.map(({ id }) => ({ id })), reports: reports.map(({ id }) => ({ id })) }]);
  });
}

test("one named record for a member of a list is sent as the list's one element, with the values beside it", async (t) => {
  const sent = [];
  const api = await corpusRuntime(t, (address, init) => {
    if (init.method === "GET") return json({ value: new URL(address).pathname.endsWith("/datasources") ? [{ name: "Orders" }, { name: "Costs" }] : [{ id: guid(1), name: "Finance" }, { id: guid(2), name: "Sales" }] });
    sent.push(JSON.parse(init.body));
    return json({});
  });
  const goal = { operations: ["power-bi/205"] };
  const list = "g1/body:updateDetails[]";
  const answers = {
    "g1/path_parameters:groupId": { id: guid(1) },
    "g1/path_parameters:reportId": { id: guid(2) },
    [`${list}.datasourceName`]: { match: { name: "Orders" } },
    [`${list}.connectionDetails.server`]: { value: "prod" },
    [`${list}.connectionDetails.database`]: { value: "sales" },
  };
  const plan = await planOf(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
  const pending = await settledRun(api, { goal, answers }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending));
  const done = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(sent, [{ updateDetails: [{ datasourceName: "Orders", connectionDetails: { server: "prod", database: "sales" } }] }]);
});

test("a record of a type the operation never takes is refused in the plan when the answer states the type, for every input with such a rule", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  let refused = 0;
  for (const id of liveOperations) for (const member of valueSourceOf(id).members) {
    const typed = member.source?.select_by?.find((entry) => [...member.records?.excludes ?? [], ...member.records?.requires ?? []].some((rule) => rule.member === entry.member));
    if (typed === undefined || member.member.includes("[]")) continue;
    const { excludes = [], requires = [] } = member.records;
    const allowed = enumOf(typed.enum_ref);
    const rule = (value) => excludes.every((entry) => entry.member !== typed.member || !entry.values.includes(value)) && requires.every((entry) => entry.member !== typed.member || entry.values.includes(value));
    const name = typed.member.split(".").at(-1);
    const answer = (value) => ({ goal: { operations: [id] }, answers: { [`g1/${member.member}`]: { match: { displayName: "Sales", [name]: value } } } });
    const wrong = allowed.find((value) => !rule(value));
    const right = allowed.find(rule);
    const outcome = (value) => planOf(api, answer(value)).then(() => undefined, (error) => error.message);
    assert.match(await outcome(wrong) ?? "", /this operation takes no record whose/u, `${id} ${member.member} ${wrong}`);
    assert.doesNotMatch(await outcome(right) ?? "", /this operation takes no record whose/u, `${id} ${member.member} ${right}`);
    refused += 1;
  }
  t.diagnostic(String(refused));
  assert.ok(refused >= 30, String(refused));
  await assert.rejects(planOf(api, { goal: { operations: ["fabric/372"] }, answers: { "g1/path_parameters:itemId": { match: { displayName: "Sales", type: "paginated report" } } } }), /whose type is "PaginatedReport"/u);
});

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
  const goal = { operations: ["power-bi/4"] };
  const report = "g1/body:reports[].id";
  const answers = {
    [report]: { match: { name: "Sales" } },
    [report + "/path_parameters:groupId"]: { set: "all" },
  };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
  let view = await settledRun(api, { goal, answers}, signal);
  if (view.status === "needs_confirmation") view = await settledRun(api, { run_id: view.run_id, confirm: view.confirmation.digest }, signal);
  assert.equal(view.status, "completed", JSON.stringify(view.error ?? view.questions));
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
  const goal = { operations: ["power-bi/201", "power-bi/198", "power-bi/202"] };
  const answers = {
    "g1/path_parameters:groupId": { match: { name: "Source" } },
    "g1/path_parameters:reportId": { set: "all" },
    "g2/path_parameters:groupId": { set: "all" },
    "g3/path_parameters:groupId": { same_as: "g1/path_parameters:groupId" },
    "g3/path_parameters:reportId": { same_as: "g1/path_parameters:reportId" },
    "g3/body:targetWorkspaceId": { same_as: "g2/path_parameters:groupId" },
    "g3/body:name": { value: "Copy" },
  };
  const prompt = await operationHandlers.operation_plan(api, { goal, answers });
  const question = questionsOf(prompt).find((entry) => entry.form.value?.pairs);
  assert.ok(question);
  answers[question.ref] = { value: [{ parent: "Sales", child: "West" }, { parent: "Costs", child: "East" }] };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
  const reviewed = await settledRun(api, { goal, answers}, signal);
  assert.equal(reviewed.status, "needs_confirmation", JSON.stringify(reviewed.error));
  assert.deepEqual(details, reports.map(({ id }) => id));
  assert.deepEqual(seenGroups, new Set(groups.map(({ id }) => id)));
  assert.deepEqual(sent, []);
  const done = await settledRun(api, { run_id: reviewed.run_id, confirm: reviewed.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.error));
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
  const goal = { operations: ["power-bi/201", "power-bi/202"] };
  const answers = {
    "g1/path_parameters:groupId": { match: { name: "West" } },
    "g1/path_parameters:reportId": { set: "all" },
    "g2/path_parameters:groupId": { match: { name: "East" } },
    "g2/path_parameters:reportId": { same_as: "g1/path_parameters:reportId" },
    "g2/body:name": { value: "Copy" },
  };
  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true);
  const result = await settledRun(api, { goal, answers}, signal);
  assert.equal(result.status, "stopped");
  assert.equal(result.error?.code, "selection_scope_mismatch");
  assert.equal(result.confirmation, undefined);
});
