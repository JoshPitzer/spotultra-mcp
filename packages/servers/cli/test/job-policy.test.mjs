import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { loadOperationCorpus } from "@spotultra/server-core";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { loadJobPolicy } from "../dist/src/operations/job-policy.js";
import { bodyOf, corpusRoot, dataFolder, errors, guid, json, project, projectAnswers, server, tenant, writeJson } from "./support/harness.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog, []);
const policy = await loadJobPolicy(corpus, checked);
const run = checked.operations.run_job.workspace.id;
const list = checked.operations.job_instances.workspace.id;
const detail = checked.operations.job_instance.workspace.id;
const invalid = { code: errors.job_policy_invalid.code };
const workspace = guid(1);
const item = guid(2);
const job = guid(3);

function fixture(id, change) {
  const resolved = new Map(checked.resolved);
  const original = resolved.get(id);
  const contract = structuredClone(original.contract);
  change(contract.sourceDocument.job, contract);
  resolved.set(id, { ...original, contract });
  return { ...checked, resolved };
}

test("the job policy uses the reconciliation contract for every state and handles qualified and unqualified UTC starts", () => {
  for (const [status, state] of Object.entries({ NotStarted: "pending", InProgress: "pending", Completed: "succeeded", Deduped: "succeeded", Failed: "failed", Cancelled: "failed", NewState: "unknown" })) {
    assert.equal(policy.classify({ status }), state);
  }
  assert.equal(policy.classify({}), "unknown");
  assert.equal(policy.classify({ status: ["Completed"] }), "unknown");
  const expected = Date.parse("2026-11-27T03:26:02.000Z");
  for (const value of ["2026-11-27T03:26:02.0000000", "2026-11-27T03:26:02Z", "2026-11-27T04:26:02+01:00"]) assert.equal(policy.startTime(value), expected);
  assert.ok(Number.isNaN(policy.startTime(null)));
  assert.ok(Object.isFrozen(policy) && Object.isFrozen(policy.types) && Object.isFrozen(policy.execution) && Object.isFrozen(policy.message));
});

test("run, list and detail declarations must exist on their own bound operations", async () => {
  for (const [role, id] of [["run", run], ["list", list], ["detail", detail]]) {
    const declaration = checked.resolved.get(id).contract.sourceDocument.job;
    assert.equal(declaration.role, role);
    const resolved = new Map(checked.resolved);
    resolved.delete(id);
    await assert.rejects(loadJobPolicy(corpus, { ...checked, resolved }), invalid, role);
    for (const raw of [undefined, "invalid", {}, { ...declaration, pending_values: ["Failed"] },
      { ...declaration, role: role === "run" ? "detail" : "run" }]) {
      const bad = fixture(id, (_, contract) => { contract.sourceDocument.job = raw; });
      await assert.rejects(loadJobPolicy(corpus, bad), invalid, role + " " + JSON.stringify(raw));
    }
  }
});

test("invalid scheduler choices, parameter encodings and job instance fields are refused", async () => {
  for (const [id, change] of [
    [run, d => { delete d.job_types.DataPipeline; }],
    [run, d => { d.job_types.Other = d.job_types.DataPipeline; }],
    [run, d => { d.job_types.Notebook.job_type = "missing"; }],
    [run, d => { d.job_types.DataPipeline.job_type = d.job_types.Notebook.job_type; }],
    [run, d => { d.job_types.Notebook.parameter_type = false; }],
    [run, d => { d.execution.type = d.execution.value; }],
    [run, d => { d.execution.parameters = "constructor"; }],
    [detail, d => { d.id = "jobType"; }],
    [detail, d => { d.failure_message = "failureReason.other"; }],
    [list, d => { d.start = "missing"; }],
    [list, d => { d.unqualified_start_suffix = "-06:00"; }],
  ]) await assert.rejects(loadJobPolicy(corpus, fixture(id, change)), invalid, String(change));
});

test("job tracking reads, shared response fields and status groups must agree", async () => {
  for (const change of [
    reads => { reads[0].spotultraId = "0"; },
    reads => { reads[1].spotultraId = "0"; },
    reads => { reads[0].spotultraId = reads[1].spotultraId; },
    reads => { reads[1].plane = "PowerBI"; },
    reads => { reads.push(structuredClone(reads[1])); },
    reads => { reads[1].completion.path = "response:missing"; },
    reads => { reads[1].completion.failedValues.push("Completed"); },
    reads => { reads[1].completion.succeededValues.pop(); },
  ]) {
    const bad = fixture(run, (_, contract) => change(contract.responseVariants[0].lifecycle.reads));
    await assert.rejects(loadJobPolicy(corpus, bad), invalid, String(change));
  }
  for (const [id, change] of [
    [list, c => { c.host = "other.invalid"; }],
    [detail, c => { c.method = "POST"; }],
    [list, c => { c.responseVariants[0].pagination.collectionPath = "missing"; }],
    [detail, c => { c.responseVariants[0].root.members.find(m => m.name === "startTimeUtc").type = "integer"; }],
    [list, c => { c.responseVariants[0].root.members.find(m => m.name === "value").items.members.find(m => m.name === "status").enum_ref = 0; }],
    [detail, c => { c.responseVariants[0].root.members.find(m => m.name === "id").format = "other"; }],
  ]) await assert.rejects(loadJobPolicy(corpus, fixture(id, (_, contract) => change(contract))), invalid, String(change));
});

test("each runtime encodes a request from its own loaded job type and parameter rules", async t => {
  const alternate = fixture(run, declaration => {
    declaration.job_types.DataPipeline = { job_type: "DefaultJob", parameter_type: "text" };
    declaration.execution = { parameters: "arguments", value: "input", type: "kind" };
  });
  const fake = tenant({
    "fabric/370": () => json(undefined, 202, { location: "https://api.fabric.microsoft.com/v1/workspaces/" + workspace + "/items/" + item + "/jobs/instances/" + job }),
    "fabric/368": () => json(bodyOf("fabric/368", 200, { id: job, itemId: item, status: "Deduped" })),
  });
  const { runtime, call, settle } = await server(t, fake);
  runtime.environment.jobPolicy = await loadJobPolicy(corpus, alternate);
  const args = { subject: project(), workspace, item, type: "DataPipeline", step: 1, parameters: { input: "abc" } };
  const result = await settle(await call("run_item_job", args), args);
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(result.values.status, "Deduped");
  assert.ok(fake.of("fabric/370")[0].path.endsWith("/jobs/DefaultJob/instances"));
  assert.deepEqual(fake.of("fabric/370")[0].body, { executionData: { arguments: { input: { input: "abc", kind: "text" } } } });
  assert.equal(policy.types.DataPipeline.job_type, "Pipeline");
});

test("unrecognized and missing states cannot allow a second exclusive job to start", async t => {
  for (const instance of [{ id: job, status: "FutureState" }, { id: job }]) {
    const fake = tenant({ "fabric/367": () => json(bodyOf("fabric/367", 200, { value: [instance] })) });
    const { call, settle } = await server(t, fake);
    const args = { subject: project(), workspace, item, type: "DataPipeline", step: 1, exclusive: true };
    const result = await settle(await call("run_item_job", args), args);
    assert.equal(result.status, "uncertain", JSON.stringify(result));
    assert.deepEqual(fake.calls.map(c => c.id), ["fabric/367"]);
  }
});

test("a resumed run reports cancellation or uncertainty without issuing another run", async t => {
  for (const [status, outcome] of [["Cancelled", "failed"], ["NewState", "uncertain"]]) {
    const fake = tenant({ "fabric/368": () => json(bodyOf("fabric/368", 200, { id: job, itemId: item, status })) });
    const data = await dataFolder(t);
    const subject = project();
    const handle = { workspace, item, type: "Notebook", parameters: {}, after: "2026-11-27T03:26:00.000Z", job };
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-1", steps: { 1: { tool: "run_item_job", status: "running", files: [], values: {}, handle, status_tool: "job_status", wait_seconds: 10 } } });
    const { call, settle } = await server(t, fake, data);
    const result = await settle(await call("job_status", { subject, run_id: "run-1", step: 1 }), { subject });
    assert.equal(result.status, outcome, JSON.stringify(result));
    assert.deepEqual(fake.calls.map(c => c.id), ["fabric/368"]);
  }
});
