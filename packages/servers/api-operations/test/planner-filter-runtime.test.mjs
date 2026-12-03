import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";
import { settledRun } from "./support/runs.mjs";

const groupId = guid(1);
const records = [{ id: guid(2), name: "first", isRefreshable: true }, { id: guid(3), name: "second", isRefreshable: true }];
const histories = [
  [{ status: "Failed", startTime: "2026-11-01T00:00:00Z", endTime: "2026-11-01T01:00:00Z" }, { status: "Completed", startTime: "2026-11-03T00:00:00Z", endTime: "2026-11-03T01:00:00Z" }],
  [{ status: "Completed", startTime: "2026-11-01T00:00:00Z", endTime: "2026-11-01T01:00:00Z" }, { status: "Failed", startTime: "2026-11-04T00:00:00Z" }],
];
const said = "In ABC select first or second with Failed or Completed refreshes in the requested window";
const group = { "g1/path_parameters:groupId": { from: "person", said, match: { name: "ABC" } } };

test("configured refresh ordering, coalesce, field operands and counts run through normal tool handlers", async (t) => {
  const methods = [];
  const api = await corpusRuntime(t, (address, init) => {
    methods.push(init.method);
    assert.equal(init.method, "GET");
    const url = new URL(address);
    if (url.pathname === "/v1.0/myorg/groups") return json({ value: [{ id: groupId, name: "ABC" }] });
    if (url.pathname.endsWith("/datasets")) return json({ value: records });
    const index = records.findIndex((record) => url.pathname.includes(record.id));
    assert.ok(index >= 0, url.pathname);
    return json({ value: histories[index] });
  });
  const discovery = await operationHandlers.operation_plan(api, { goal: { operations: ["power-bi/184"], need: { said } }, answers: group, expand: [{ list: "power-bi/160", child: "power-bi/183" }] });
  const parentSchema = discovery.lists["power-bi/160"];
  const relationship = parentSchema.conditions.find((entry) => entry.member === "power-bi/183");
  assert.ok(relationship.operators.includes("count_where"));
  assert.ok(relationship.operators.includes("latest_where"));
  assert.match(relationship.ordering.basis, /learn.microsoft.com/u);
  const dates = relationship.conditions.filter((entry) => entry.compare === "date" && !entry.member.includes("[]"));
  assert.ok(dates.every((entry) => entry.comparison.unit === "UTC instant" && entry.field_operand));
  assert.ok(discovery.condition_forms.texts.expressions.includes("$coalesce"));

  const cases = [
    [{ name: { $or: ["first", "second"] } }, records.map((record) => record.id)],
    [{ name: { present: true }, "power-bi/183": { count_where: { where: { status: "Failed", startTime: { after: "2026-11-01" } }, count: { equal: 1 }, distinct_by: "status" } } }, [records[1].id]],
    [{ "power-bi/183": { latest_where: { where: { status: "Failed" } } } }, [records[1].id]],
    [{ "power-bi/183": { latest_where: { where: { $coalesce: { fields: ["endTime", "startTime"], test: { after: "2026-11-03" } } } } } }, [records[1].id]],
    [{ "power-bi/183": { count_where: { where: { endTime: { after: { field: "startTime" } } }, count: { at_least: 1 } } } }, records.map((record) => record.id)],
  ];
  cases.push(...cases.filter(([where]) => where["power-bi/183"]).map(([where, expected]) => [{ $or: [{ $or: [where, { name: "first" }] }, { name: "second" }] }, records.map((record) => record.id)]));
  for (const [where, expected] of cases) {
    const choose = { from: "person", said, set: { where } };
    const readGoal = { operations: ["power-bi/160"], need: { said } };
    const answers = { ...group, "g1/list": choose };
    const readPlan = await operationHandlers.operation_plan(api, { goal: readGoal, answers });
    assert.equal(readPlan.runnable, true, JSON.stringify([readPlan.questions, readPlan.blocked]));
    const read = await settledRun(api, { goal: readGoal, answers, plan_sha256: readPlan.plan_sha256 }, signal);
    assert.deepEqual(read.result?.records.map((record) => record.id), expected, JSON.stringify(read));
    const writeGoal = { operations: ["power-bi/184"], need: { said } };
    const writeAnswers = { ...group, "g1/path_parameters:datasetId": choose };
    const writePlan = await operationHandlers.operation_plan(api, { goal: writeGoal, answers: writeAnswers });
    assert.equal(writePlan.runnable, true, JSON.stringify([writePlan.questions, writePlan.blocked]));
    const preview = await settledRun(api, { goal: writeGoal, answers: writeAnswers, plan_sha256: writePlan.plan_sha256 }, signal);
    assert.equal(preview.status, "needs_confirmation", JSON.stringify(preview));
    assert.deepEqual(preview.confirmation.set.targets.map((record) => record.id), expected);
  }
  assert.ok(methods.length > 0);
  assert.ok(methods.every((method) => method === "GET"));
});

test("a second ordered relationship uses job startTimeUtc and child ID distinct semantics through tool handlers", async (t) => {
  const pipelines = records.map((record) => ({ id: record.id, displayName: record.name, type: "DataPipeline", workspaceId: groupId }));
  const jobs = pipelines.map((pipeline, index) => [
    { id: guid(10 + index), itemId: pipeline.id, jobType: "Pipeline", invokeType: "Manual", status: "Completed", startTimeUtc: "2026-11-01T00:00:00Z", endTimeUtc: "2026-11-01T01:00:00Z" },
    { id: guid(20 + index), itemId: pipeline.id, jobType: "Pipeline", invokeType: "Manual", status: index === 0 ? "Failed" : "Completed", startTimeUtc: "2026-11-04T00:00:00Z" },
  ]);
  const api = await corpusRuntime(t, (address, init) => {
    assert.equal(init.method, "GET", "selection must never write");
    const url = new URL(address);
    if (url.pathname === "/v1/workspaces") return json({ value: [{ id: groupId, displayName: "ABC", type: "Workspace" }] });
    if (url.pathname.endsWith("/dataPipelines")) return json({ value: pipelines });
    const index = pipelines.findIndex((pipeline) => url.pathname.includes(pipeline.id));
    assert.ok(index >= 0, url.pathname);
    return url.searchParams.has("continuationToken") ? json({ value: [jobs[index][1]] }) : json({ value: [jobs[index][0]], continuationToken: "next", continuationUri: url.origin + url.pathname + "?continuationToken=next" });
  });
  const base = { "g1/path_parameters:workspaceId": { from: "person", said, match: { displayName: "ABC" } } };
  const cases = [
    { "fabric/367": { latest_where: { where: { status: "Failed" } } } },
    { "fabric/367": { count_where: { where: { status: "Failed" }, distinct_by: "itemId", count: { equal: 1 } } } },
    { "fabric/367": { latest_where: { where: { status: "Failed", $coalesce: { fields: ["endTimeUtc", "startTimeUtc"], test: { after: "2026-11-03" } } } } } },
  ];
  for (const where of cases) {
    const choose = { from: "person", said, set: { where } };
    for (const write of [false, true]) {
      const goal = { operations: [write ? "fabric/201" : "fabric/199"], need: { said } };
      const answers = { ...base, [write ? "g1/path_parameters:dataPipelineId" : "g1/list"]: choose };
      const plan = await operationHandlers.operation_plan(api, { goal, answers });
      assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
      const result = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
      const selected = write ? result.confirmation?.set.targets : result.result?.records;
      assert.deepEqual(selected?.map((record) => record.id), [pipelines[0].id], JSON.stringify(result));
    }
  }
});

for (const write of [false, true]) {
  test(`QA F1 capped Fabric jobs preserve count, distinct and latest uncertainty write=${write}`, async (t) => {
    let size = 100;
    const api = await corpusRuntime(t, (address, init) => {
      assert.equal(init.method, "GET");
      const url = new URL(address);
      if (url.pathname === "/v1/workspaces") return json({ value: [{ id: groupId, displayName: "ABC", type: "Workspace" }] });
      if (url.pathname.endsWith("/dataPipelines")) return json({ value: [{ id: records[0].id, displayName: "first", type: "DataPipeline", workspaceId: groupId }] });
      assert.ok(url.pathname.endsWith("/jobs/instances"), url.pathname);
      return json({ value: Array.from({ length: size }, (_, index) => ({ id: guid(100 + index), itemId: records[0].id, jobType: "Pipeline", invokeType: "Manual", status: index < 2 ? "Failed" : "Completed", startTimeUtc: new Date(Date.UTC(2026, 10, 29, 0, index)).toISOString(), endTimeUtc: new Date(Date.UTC(2026, 10, 29, 0, index, 30)).toISOString() })) });
    });
    const execute = async (test) => {
      const goal = { operations: [write ? "fabric/201" : "fabric/199"], need: { said } };
      const answers = {
        "g1/path_parameters:workspaceId": { from: "person", said, match: { displayName: "ABC" } },
        [write ? "g1/path_parameters:dataPipelineId" : "g1/list"]: { from: "person", said, set: { where: { "fabric/367": test } } },
      };
      const plan = await operationHandlers.operation_plan(api, { goal, answers });
      assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
      return settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
    };
    const count = (threshold, distinct = false) => ({ count_where: { where: { status: "Failed", startTimeUtc: { after: "2026-11-23" } }, count: threshold, ...(distinct ? { distinct_by: "itemId" } : {}) } });
    for (const predicate of [count({ at_most: 2 }), count({ equal: 2 }), count({ equal: 1 }, true), { latest_where: { where: { status: "Failed" } } }]) {
      const view = await execute(predicate);
      if (write) assert.equal(view.confirmation, undefined, JSON.stringify(view));
      else {
        assert.deepEqual(view.result.records, []);
        assert.equal(view.steps.find((step) => step.step === "g1").undecided, 1);
        const evidence = view.steps.find((step) => step.step === "g1").selection_evidence[0].matched_in[0];
        assert.equal(evidence.outcome, "undetermined");
        if (predicate.count_where) assert.equal(evidence.upper_bound, null);
      }
    }
    const lower = await execute(count({ at_least: 2 }));
    assert.deepEqual((write ? lower.confirmation.set.targets : lower.result.records).map((entry) => entry.id), [records[0].id]);
    size = 99;
    const complete = await execute(count({ equal: 2 }));
    assert.deepEqual((write ? complete.confirmation.set.targets : complete.result.records).map((entry) => entry.id), [records[0].id]);
  });
}

for (const write of [false, true]) for (const reverse of [false, true]) {
  test(`QA R2 child branch evidence remains separate in normal handlers write=${write} reverse=${reverse}`, async (t) => {
    const api = await corpusRuntime(t, (address, init) => {
      assert.equal(init.method, "GET");
      const url = new URL(address);
      if (url.pathname === "/v1.0/myorg/groups") return json({ value: [{ id: groupId, name: "ABC" }] });
      if (url.pathname.endsWith("/datasets")) return json({ value: [records[0]] });
      assert.ok(url.pathname.endsWith("/refreshes"));
      return json({ value: [{ status: "Failed", startTime: "2026-11-29T00:00:00Z" }, { status: "Completed", startTime: "2026-11-01T00:00:00Z" }] });
    });
    const statuses = reverse ? ["Completed", "Failed"] : ["Failed", "Completed"];
    const choose = { from: "person", said, set: { where: { $or: statuses.map((status) => ({ "power-bi/183": { count_where: { where: { status, startTime: { after: "2026-11-23" } }, count: { equal: 1 } } } })) } } };
    const goal = { operations: [write ? "power-bi/184" : "power-bi/160"], need: { said } };
    const answers = { ...group, [write ? "g1/path_parameters:datasetId" : "g1/list"]: choose };
    const plan = await operationHandlers.operation_plan(api, { goal, answers });
    const view = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
    const selected = write ? view.confirmation.set.targets : view.result.records;
    assert.deepEqual(selected.map((record) => record.id), [records[0].id]);
    const evidence = (write ? view.confirmation.set.targets : view.steps.find((step) => step.step === "g1").selection_evidence)[0].matched_in;
    assert.equal(evidence.length, 2);
    assert.equal(new Set(evidence.map((entry) => entry.condition_ref)).size, 2);
    evidence.forEach((entry, index) => {
      assert.ok(entry.condition_ref.includes(`/$or${index}/where:power-bi/183`));
      assert.equal(entry.outcome, statuses[index] === "Failed" ? "match" : "no_match");
      assert.equal(entry.count, statuses[index] === "Failed" ? 1 : 0);
    });
    assert.equal(evidence.find((entry) => entry.outcome === "match").records[0].status, "Failed");
  });
}

for (const write of [false, true]) for (const empty of [false, true]) for (const distinct of [false, true]) {
  test(`aggregate count descriptions identify the population and thresholds write=${write} empty=${empty} distinct=${distinct}`, async (t) => {
    let noChildren = false;
    const api = await corpusRuntime(t, (address, init) => {
      assert.equal(init.method, "GET");
      const url = new URL(address);
      if (url.pathname === "/v1/workspaces") return json({ value: [{ id: groupId, displayName: "ABC", type: "Workspace" }] });
      if (url.pathname.endsWith("/dataPipelines")) return json({ value: [{ id: records[0].id, displayName: "first", type: "DataPipeline", workspaceId: groupId }] });
      assert.ok(url.pathname.endsWith("/jobs/instances"));
      return json({ value: noChildren ? [] : Array.from({ length: 3 }, (_, index) => ({ id: guid(400 + index), itemId: records[0].id, jobType: "Pipeline", invokeType: "Manual", status: index < 2 ? "Failed" : "Completed", startTimeUtc: "2026-11-29T00:00:00Z" })) });
    });
    const expectedSubject = distinct ? "the number of distinct values of jobType among matching child records" : "the number of matching child records";
    const execute = async (count, phrase) => {
      const goal = { operations: [write ? "fabric/201" : "fabric/199"], need: { said } };
      const answers = {
        "g1/path_parameters:workspaceId": { from: "person", said, match: { displayName: "ABC" } },
        [write ? "g1/path_parameters:dataPipelineId" : "g1/list"]: { from: "person", said, set: { where: { "fabric/367": { count_where: { where: empty ? {} : { status: "Failed" }, count, ...(distinct ? { distinct_by: "jobType" } : {}) } } } } },
      };
      const plan = await operationHandlers.operation_plan(api, { goal, answers });
      assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]));
      const view = await settledRun(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
      assert.deepEqual((write ? view.confirmation.set.targets : view.result.records).map((record) => record.id), [records[0].id]);
      const descriptions = write ? view.confirmation.set.conditions_read_as : view.conditions_read_as;
      assert.equal(descriptions.length, 1);
      const description = descriptions[0];
      assert.ok(description.includes(expectedSubject + " " + phrase), description);
      assert.ok(description.includes("JobScheduler_ListItemJobInstances (fabric/367)"), description);
      assert.ok(description.includes(empty ? "Child predicate: all child records (empty predicate)." : 'status is exactly "Failed"'), description);
      assert.doesNotMatch(description, /\bid (?:equals|is at least|is at most|is above|is below)\b/u);
      assert.doesNotMatch(description, /without a value that can be read|Units:/u);
    };
    const amount = distinct ? 1 : empty ? 3 : 2;
    for (const [count, phrase] of [
      [{ equal: amount }, `equals ${amount}`],
      [{ above: amount - 1 }, `is greater than ${amount - 1}`],
      [{ below: amount + 1 }, `is less than ${amount + 1}`],
      [{ at_least: amount }, `is at least ${amount}`],
      [{ at_most: amount }, `is at most ${amount}`],
      [{ above: amount - 1, below: amount + 1 }, `is greater than ${amount - 1} and is less than ${amount + 1}`],
      [{ at_least: amount, at_most: amount }, `is at least ${amount} and is at most ${amount}`],
      [{ at_least: amount, below: amount + 1 }, `is at least ${amount} and is less than ${amount + 1}`],
    ]) await execute(count, phrase);
    noChildren = true;
    await execute({ equal: 0 }, "equals 0");
    await execute({ at_most: 0 }, "is at most 0");
  });
}
