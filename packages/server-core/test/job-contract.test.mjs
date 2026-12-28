import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { executorSettings } from "../dist/src/index.js";
import { loadOperationContractJson, runParameters } from "../dist/src/contracts/index.js";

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

const schedule = () => {
  const contract = read(372);
  const { job_types, inputs: { job_type, execution: at }, execution } = read(370).job;
  contract.job = { role: "schedule", job_types, inputs: { job_type, execution: at }, execution };
  return contract;
};

test("a schedule declares the form of its parameters like a run, without a list of its own", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(runParameters(load(JSON.stringify(schedule())).sourceDocument).forms)), JSON.parse(JSON.stringify(runParameters(load(JSON.stringify(read(370))).sourceDocument).forms)));
  for (const change of [(job) => { job.inputs.parameters = "body:parameters"; }, (job) => { delete job.inputs.execution; }, (job) => { job.inputs.execution = "body:nothing"; }]) {
    const contract = schedule();
    change(contract.job);
    assert.throws(() => load(JSON.stringify(contract)), { message: "Operation contract is invalid" }, String(change));
  }
});

test("a scheduled job type that names the member for a parameter's name takes its parameters as a list, and any other as an object", () => {
  const contract = schedule();
  contract.job.job_types.Notebook = { job_type: "RunNotebook", parameter_type: "String", parameter_name: "name" };
  const forms = (value) => JSON.parse(JSON.stringify(runParameters(load(JSON.stringify(value)).sourceDocument).forms));
  assert.deepEqual(forms(contract), { RunNotebook: { parameters: [{ name: "<name>", type: "String", value: "<value>" }] }, Pipeline: { parameters: { "<name>": "<value>" } } });
  assert.deepEqual(forms(schedule()).RunNotebook, { parameters: { "<name>": { value: "<value>", type: "string" } } });
  for (const wrong of ["value", "type", "", "prototype", 5, null]) {
    contract.job.job_types.Notebook.parameter_name = wrong;
    assert.throws(() => load(JSON.stringify(contract)), { message: "Operation contract is invalid" }, String(wrong));
  }
  const run = read(370);
  run.job.job_types.Notebook.parameter_name = "name";
  assert.throws(() => load(JSON.stringify(run)), { message: "Operation contract is invalid" });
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
