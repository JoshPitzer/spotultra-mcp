import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { executorSettings } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const root = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url)));
const read = id => JSON.parse(readFileSync(join(root, "fabric", String(id), "operation-contract/operation-contract.json"), "utf8"));
const load = text => loadOperationContractJson(text, executorSettings.contract);

test("the scheduler reads share the run lifecycle and own separate job fields", () => {
  const [run, list, detail] = [370, 367, 368].map(id => load(JSON.stringify(read(id))));
  const reads = run.responseVariants.find(v => v.status === 202).lifecycle.reads;
  assert.equal(run.sourceDocument.job.role, "run");
  for (const [contract, role, disposition] of [[list, "list", "accepted_untrackable"], [detail, "detail", "poll"]]) {
    assert.equal(contract.sourceDocument.job.role, role);
    assert.ok(Object.isFrozen(contract.sourceDocument.job));
    const link = reads.find(read => read.disposition === disposition);
    assert.equal(link.plane, contract.plane);
    assert.equal(link.spotultraId, contract.spotultraId);
  }
  assert.ok(Object.isFrozen(run.sourceDocument.job.job_types.Notebook));
});

test("job role, nested fields and item mappings have closed shapes", () => {
  for (const [id, change] of [
    [367, job => { job.role = "run"; }],
    [367, job => { job.id = "id"; }],
    [367, job => { delete job.unqualified_start_suffix; }],
    [368, job => { job.failure_message = "failureReason.constructor"; }],
    [368, job => { job.failure_message = job.id; }],
    [368, job => { job.pending_values = ["Other"]; }],
    [370, job => { job.job_types = {}; }],
    [370, job => { job.job_types.DataPipeline.job_type = job.job_types.Notebook.job_type; }],
    [370, job => { job.job_types.Notebook.extra = 1; }],
    [370, job => { delete job.job_types.DataPipeline.parameter_type; }],
    [370, job => { job.execution.parameters = "prototype"; }],
    [370, job => { job.execution.type = job.execution.value; }],
    [370, job => { job.execution.extra = "field"; }],
  ]) {
    const contract = read(id);
    change(contract.job);
    assert.throws(() => load(JSON.stringify(contract)), { message: "Operation contract is invalid" }, String(change));
  }
});

test("repeated keys cannot override job metadata at any level", () => {
  const text = JSON.stringify(read(370));
  for (const name of ["job", "role", "job_types", "Notebook", "parameter_type", "execution"]) {
    const key = JSON.stringify(name) + ":";
    const duplicate = text.replace(key, key + "null," + key);
    assert.notEqual(duplicate, text);
    assert.deepEqual(JSON.parse(duplicate), JSON.parse(text));
    assert.throws(() => load(duplicate), { message: "Operation contract is invalid" }, name);
  }
});
