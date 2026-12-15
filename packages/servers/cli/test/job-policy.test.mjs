import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadOperationCorpus } from "@spotultra/server-core";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { loadJobPolicy } from "../dist/src/operations/job-policy.js";
import { bodyOf, corpusRoot, dataFolder, errors, guid, json, project, projectAnswers, server, tenant, writeJson } from "./support/harness.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog);
const policy = await loadJobPolicy(corpus, checked);
const file = "fabric-job-execution.json";
const doc = JSON.parse(readFileSync(join(corpusRoot, file), "utf8"));
const workspace = guid(1);
const item = guid(2);
const job = guid(3);

function fixture(raw) {
  return { ...corpus, catalog: { ...corpus.catalog, async readText(name) {
    assert.equal(name, file);
    if (raw === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return raw;
  } } };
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

test("missing or malformed job policy and incompatible contract references are refused", async () => {
  const error = { code: errors.job_policy_invalid.code };
  for (const raw of [undefined, "invalid", "{}", JSON.stringify({ ...doc, pending_values: ["Failed"] })]) await assert.rejects(loadJobPolicy(fixture(raw), checked), error);
  for (const change of [
    d => { delete d.job_types.DataPipeline; },
    d => { d.job_types.Other = d.job_types.DataPipeline; },
    d => { d.job_types.Notebook.job_type = "missing"; },
    d => { d.job_types.DataPipeline.job_type = d.job_types.Notebook.job_type; },
    d => { d.job_types.Notebook.parameter_type = false; },
    d => { d.execution.type = d.execution.value; },
    d => { d.execution.parameters = "constructor"; },
    d => { d.instance.id = "jobType"; },
    d => { d.instance.failure_message = "failureReason.other"; },
    d => { d.instance.start = "missing"; },
    d => { d.instance.unqualified_start_suffix = "-06:00"; },
  ]) {
    const copy = structuredClone(doc);
    change(copy);
    await assert.rejects(loadJobPolicy(fixture(JSON.stringify(copy)), checked), error, String(change));
  }
  for (const change of [
    reads => { reads[0].spotultraId = "0"; },
    reads => { reads[1].spotultraId = "0"; },
    reads => { reads[1].completion.path = "response:missing"; },
    reads => { reads[1].completion.failedValues.push("Completed"); },
    reads => { reads[1].completion.succeededValues.pop(); },
  ]) {
    const resolved = new Map(checked.resolved);
    const id = checked.operations.run_job.workspace.id;
    const original = resolved.get(id);
    const contract = structuredClone(original.contract);
    change(contract.responseVariants[0].lifecycle.reads);
    resolved.set(id, { ...original, contract });
    await assert.rejects(loadJobPolicy(corpus, { ...checked, resolved }), error);
  }
});

test("each runtime encodes a request from its own loaded job type and parameter rules", async t => {
  const alternate = structuredClone(doc);
  alternate.job_types.DataPipeline = { job_type: "DefaultJob", parameter_type: "text" };
  alternate.execution = { parameters: "arguments", value: "input", type: "kind" };
  const fake = tenant({
    "fabric/370": () => json(undefined, 202, { location: "https://api.fabric.microsoft.com/v1/workspaces/" + workspace + "/items/" + item + "/jobs/instances/" + job }),
    "fabric/368": () => json(bodyOf("fabric/368", 200, { id: job, itemId: item, status: "Deduped" })),
  });
  const { runtime, call, settle } = await server(t, fake);
  runtime.environment.jobPolicy = await loadJobPolicy(fixture(JSON.stringify(alternate)), checked);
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
