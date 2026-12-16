import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { bodyOf, dataFolder, errors, guid, json, project, projectAnswers, projectWork, readJson, server, tenant, writeJson, writePayload } from "./support/harness.mjs";

const workspace = guid(10);
const lakehouse = guid(30);
const notebook = guid(40);
const job = guid(50);
const connection = guid(60);
const pipeline = guid(70);

function jobs(states, failure, item = notebook) {
  let polls = 0;
  return {
    "fabric/370": () => json(undefined, 202, { location: `https://api.fabric.microsoft.com/v1/workspaces/${workspace}/items/${item}/jobs/instances/${job}`, "retry-after": "1" }),
    "fabric/368": () => {
      const status = states[Math.min(polls++, states.length - 1)];
      return json(bodyOf("fabric/368", 200, { id: job, itemId: item, status, startTimeUtc: "2026-11-27T03:26:28.4561641", ...(status === "Failed" ? { failureReason: { message: failure } } : {}) }), 200, { "retry-after": "1" });
    },
  };
}

test("deploy_item creates a lakehouse without a definition and needs no payload", async (t) => {
  const fake = tenant({ "fabric/411": () => json(bodyOf("fabric/411", 201, { id: lakehouse, displayName: "lh_profiling" }), 201) });
  const subject = project();
  const { call, settle } = await server(t, fake);
  const args = { subject, workspace, type: "Lakehouse", display_name: "lh_profiling", step: 1 };
  const done = await settle(await call("deploy_item", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(done.values, { item_id: lakehouse, created: true });
  assert.deepEqual(fake.of("fabric/411")[0].body, { displayName: "lh_profiling" });
});

test("deploy_item creates a notebook from its payload with the definition format its type names, and a lakehouse is never updated", async (t) => {
  const fake = tenant({ "fabric/509": () => json(bodyOf("fabric/509", 201, { id: notebook, displayName: "nb_profiling" }), 201) });
  const data = await dataFolder(t);
  const subject = project();
  await writePayload(join(projectWork(data, subject), "payload", "notebook"), { "artifact.content.ipynb": { nbformat: 4, cells: [] } });
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, type: "Notebook", display_name: "nb_profiling", payload: "notebook", step: 1 };
  const done = await settle(await call("deploy_item", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const sent = fake.of("fabric/509")[0].body;
  assert.equal(sent.definition.format, "ipynb");
  assert.deepEqual(sent.definition.parts.map((part) => [part.path, part.payloadType]), [["artifact.content.ipynb", "InlineBase64"]]);
  const refused = await call("deploy_item", { subject, workspace, type: "Lakehouse", item: lakehouse, step: 2, run_id: done.run_id });
  assert.equal(refused.error.code, errors.input_invalid.code);
});

test("run_item_job runs a notebook with string parameters, waits for the job to end and files the job instance", async (t) => {
  const fake = tenant(jobs(["InProgress", "Completed"]));
  const data = await dataFolder(t);
  const subject = project();
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: notebook, type: "Notebook", parameters: { request_file: "abfss://w@onelake/l/Files/request.json" }, step: 1 };
  const first = await call("run_item_job", args);
  assert.equal(first.status_tool, "job_status");
  const done = await settle(first, args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(done.values, { status: "Completed", job });
  const sent = fake.of("fabric/370")[0];
  assert.equal(sent.path, `/v1/workspaces/${workspace}/items/${notebook}/jobs/RunNotebook/instances`);
  assert.deepEqual(sent.body, { executionData: { parameters: { request_file: { value: "abfss://w@onelake/l/Files/request.json", type: "string" } } } });
  const filed = await readJson(join(projectAnswers(data, subject), notebook, "jobs", "instance.json"));
  assert.equal(filed.answer.status, "Completed");
  assert.equal(done.handle.job, job);
});

test("run_item_job fails with the reason the service gives when the job fails", async (t) => {
  const fake = tenant(jobs(["Failed"], "Spark session could not start"));
  const subject = project();
  const { call, settle } = await server(t, fake);
  const args = { subject, workspace, item: notebook, type: "Notebook", parameters: {}, step: 1 };
  const done = await settle(await call("run_item_job", args), args);
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, errors.job_failed.code);
  assert.match(done.error.message, /Failed: Spark session could not start/u);
  assert.deepEqual(done.values, { status: "Failed", job });
});

test("deploy_item creates a data pipeline from its payload and replaces its definition when given the item", async (t) => {
  const fake = tenant({
    "fabric/200": () => json(bodyOf("fabric/200", 201, { id: pipeline, displayName: "pl_profiling", type: "DataPipeline" }), 201),
    "fabric/213": () => json(undefined, 200),
  });
  const data = await dataFolder(t);
  const subject = project();
  await writePayload(join(projectWork(data, subject), "payload", "pipeline"), { "pipeline-content.json": { properties: { activities: [] } } });
  const { call, settle } = await server(t, fake, data);
  const create = { subject, workspace, type: "DataPipeline", display_name: "pl_profiling", payload: "pipeline", step: 1 };
  const created = await settle(await call("deploy_item", create), create);
  assert.equal(created.status, "completed", JSON.stringify(created));
  assert.deepEqual(created.values, { item_id: pipeline, created: true });
  const sent = fake.of("fabric/200")[0].body;
  assert.equal(sent.displayName, "pl_profiling");
  assert.equal(sent.definition.format, undefined);
  assert.deepEqual(sent.definition.parts.map((part) => [part.path, part.payloadType]), [["pipeline-content.json", "InlineBase64"]]);
  const update = { subject, workspace, type: "DataPipeline", item: pipeline, payload: "pipeline", step: 2, run_id: created.run_id };
  const updated = await settle(await call("deploy_item", update), update);
  assert.equal(updated.status, "completed", JSON.stringify(updated));
  assert.deepEqual(updated.values, { item_id: pipeline, created: false });
  const replaced = fake.of("fabric/213")[0];
  assert.equal(replaced.path, `/v1/workspaces/${workspace}/dataPipelines/${pipeline}/updateDefinition`);
  assert.deepEqual(replaced.body.definition.parts.map((part) => part.path), ["pipeline-content.json"]);
});

test("run_item_job runs a data pipeline with its parameters as plain values and waits for the job to end", async (t) => {
  const fake = tenant(jobs(["NotStarted", "InProgress", "Completed"], undefined, pipeline));
  const data = await dataFolder(t);
  const subject = project();
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: pipeline, type: "DataPipeline", parameters: { request_file: "Files/profiling/requests/r1.json" }, step: 1 };
  const done = await settle(await call("run_item_job", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(done.values, { status: "Completed", job });
  const sent = fake.of("fabric/370")[0];
  assert.equal(sent.path, `/v1/workspaces/${workspace}/items/${pipeline}/jobs/Pipeline/instances`);
  assert.deepEqual(sent.body, { executionData: { parameters: { request_file: "Files/profiling/requests/r1.json" } } });
  assert.equal(fake.of("fabric/368").length, 3);
});

test("run_item_job fails a data pipeline run with the reason the service gives", async (t) => {
  const fake = tenant(jobs(["InProgress", "Failed"], "Operation on target Copy1 failed: Login failed", pipeline));
  const subject = project();
  const { call, settle } = await server(t, fake);
  const args = { subject, workspace, item: pipeline, type: "DataPipeline", parameters: { run_id: "r1" }, step: 1 };
  const done = await settle(await call("run_item_job", args), args);
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, errors.job_failed.code);
  assert.match(done.error.message, /Failed: Operation on target Copy1 failed: Login failed/u);
  assert.deepEqual(done.values, { status: "Failed", job });
  assert.equal(fake.of("fabric/370").length, 1);
});

test("an interrupted pipeline run is waited for only when the item's jobs show which one it started, and is otherwise uncertain or not made, never sent again", async (t) => {
  const sent = "2026-11-27T03:26:00.000Z";
  for (const [instances, expected] of [
    [[{ id: guid(51), status: "Completed", startTimeUtc: "2026-11-27T03:00:00.0000000" }, { id: job, status: "InProgress", startTimeUtc: "2026-11-27T03:26:02.1000000" }], "completed"],
    [[{ id: job, status: "NotStarted", startTimeUtc: null }], "uncertain"],
    [[{ id: job, status: "InProgress", startTimeUtc: "2026-11-27T03:25:57.0000000" }], "uncertain"],
    [[{ id: guid(51), status: "InProgress", startTimeUtc: "2026-11-27T03:26:01.0000000" }, { id: job, status: "InProgress", startTimeUtc: "2026-11-27T03:26:02.0000000" }], "uncertain"],
    [[{ id: guid(51), status: "Completed", startTimeUtc: "2026-11-27T03:00:00.0000000" }], "failed"],
  ]) {
    const fake = tenant({ ...jobs(["Completed"], undefined, pipeline), "fabric/367": () => json(bodyOf("fabric/367", 200, { value: instances })) });
    const data = await dataFolder(t);
    const subject = project();
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), interrupted("run_item_job", "job_status", { workspace, item: pipeline, type: "DataPipeline", parameters: {}, after: sent }));
    const { call, settle } = await server(t, fake, data);
    const done = await settle(await call("job_status", { subject, run_id: "run-1", step: 1 }), { subject });
    assert.equal(done.status, expected, JSON.stringify({ instances, done }));
    if (expected === "completed") assert.deepEqual(done.values, { status: "Completed", job });
    if (expected === "uncertain") assert.equal(done.error.code, errors.work_interrupted.code);
    if (expected === "failed") assert.equal(done.error.code, errors.change_not_made.code);
    assert.equal(fake.of("fabric/370").length, 0);
  }
});

test("an interrupted pipeline run whose id was recorded is waited for without listing the item's jobs", async (t) => {
  const fake = tenant(jobs(["InProgress", "Completed"], undefined, pipeline));
  const data = await dataFolder(t);
  const subject = project();
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), interrupted("run_item_job", "job_status", { workspace, item: pipeline, type: "DataPipeline", parameters: {}, after: "2026-11-27T03:26:00.000Z", job }));
  const { call, settle, runtime } = await server(t, fake, data);
  const events = [];
  runtime.environment.polling = { delay: () => { events.push("policy"); return 37; } };
  runtime.environment.sleep = async (delay) => events.push(["sleep", delay, fake.calls.length]);
  const done = await settle(await call("job_status", { subject, run_id: "run-1", step: 1 }), { subject });
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(done.values, { status: "Completed", job });
  assert.deepEqual(events, ["policy", ["sleep", 37, 1]]);
  assert.deepEqual(fake.calls.map(({ id }) => id), ["fabric/368", "fabric/368"]);
  assert.equal(fake.calls.filter((sent) => sent.id !== "fabric/368").length, 0);
});

test("an exclusive pipeline run adopts a job already queued or in progress, waits for it as its own and sends no run", async (t) => {
  for (const status of ["NotStarted", "InProgress"]) {
    const fake = tenant({
      ...jobs(["InProgress", "Completed"], undefined, pipeline),
      "fabric/367": () => json(bodyOf("fabric/367", 200, { value: [{ id: guid(51), status: "Completed", startTimeUtc: "2026-11-27T03:00:00.0000000" }, { id: job, status, startTimeUtc: "2026-11-27T03:26:02.0000000" }] })),
    });
    const subject = project();
    const { call, settle } = await server(t, fake);
    const args = { subject, workspace, item: pipeline, type: "DataPipeline", parameters: { run_id: "r1" }, exclusive: true, step: 1 };
    const done = await settle(await call("run_item_job", args), args);
    assert.equal(done.status, "completed", JSON.stringify(done));
    assert.deepEqual(done.values, { status: "Completed", job, adopted: true });
    assert.equal(fake.of("fabric/370").length, 0);
    assert.equal(done.handle.job, job);
  }
});

test("an exclusive pipeline run starts its own job when none is under way, and is uncertain when the item's jobs cannot be read", async (t) => {
  for (const [list, expected, sent] of [
    [() => json(bodyOf("fabric/367", 200, { value: [{ id: guid(51), status: "Completed", startTimeUtc: "2026-11-27T03:00:00.0000000" }] })), "completed", 1],
    [() => json({ errorCode: "InternalError", message: "busy" }, 500), "uncertain", 0],
    [() => json({}), "uncertain", 0],
  ]) {
    const fake = tenant({ ...jobs(["InProgress", "Completed"], undefined, pipeline), "fabric/367": list });
    const subject = project();
    const { call, settle } = await server(t, fake);
    const args = { subject, workspace, item: pipeline, type: "DataPipeline", parameters: { run_id: "r1" }, exclusive: true, step: 1 };
    const done = await settle(await call("run_item_job", args), args);
    assert.equal(done.status, expected, JSON.stringify(done));
    if (expected === "completed") assert.deepEqual(done.values, { status: "Completed", job });
    assert.equal(fake.of("fabric/370").length, sent);
  }
});

test("without exclusive the shared notebook runs twice at once, with no read of its jobs", async (t) => {
  const fake = tenant(jobs(["InProgress", "Completed"]));
  const { call, settle } = await server(t, fake);
  const runs = [project("semantic-models", 1), project("semantic-models", 2)].map(async (subject) => {
    const args = { subject, workspace, item: notebook, type: "Notebook", parameters: {}, step: 1 };
    return settle(await call("run_item_job", args), args);
  });
  for (const done of await Promise.all(runs)) assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(fake.of("fabric/370").length, 2);
  assert.equal(fake.of("fabric/367").length, 0);
});

test("an adopted job whose wait was interrupted is waited for again by its recorded id and still reported adopted", async (t) => {
  const fake = tenant(jobs(["InProgress", "Completed"], undefined, pipeline));
  const data = await dataFolder(t);
  const subject = project();
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), interrupted("run_item_job", "job_status", { workspace, item: pipeline, type: "DataPipeline", parameters: {}, exclusive: true, after: "2026-11-27T03:26:00.000Z", job, adopted: true }));
  const { call, settle } = await server(t, fake, data);
  const done = await settle(await call("job_status", { subject, run_id: "run-1", step: 1 }), { subject });
  assert.deepEqual(done.values, { status: "Completed", job, adopted: true });
  assert.equal(fake.of("fabric/370").length, 0);
});

test("write_onelake_file uploads the payload's one file to the lakehouse path and read_onelake_file files what is there", async (t) => {
  const content = { run_id: "r1", sources: [{ name: "crm", path: "abfss://x" }] };
  const fake = tenant({
    "onelake/15": () => json(undefined, 201),
    "onelake/43": () => json(content),
  });
  const data = await dataFolder(t);
  const subject = project();
  await writePayload(join(projectWork(data, subject), "payload", "request"), { "request.json": content });
  const { call, settle } = await server(t, fake, data);
  const write = { subject, workspace, item: lakehouse, path: "request.json", payload: "request", step: 1 };
  const written = await settle(await call("write_onelake_file", write), write);
  assert.equal(written.status, "completed", JSON.stringify(written));
  assert.deepEqual(written.values, { path: "request.json" });
  const upload = fake.of("onelake/15")[0];
  assert.equal(upload.path, `/${workspace}/${lakehouse}/request.json`);
  assert.deepEqual(upload.body, content);
  const read = { subject, workspace, item: lakehouse, path: "request.json", step: 2, run_id: written.run_id };
  const found = await settle(await call("read_onelake_file", read), read);
  assert.equal(found.status, "completed", JSON.stringify(found));
  const filed = await readJson(join(projectAnswers(data, subject), lakehouse, "files", "read.json"));
  assert.deepEqual(filed.answer, content);
});

test("write_onelake_file refuses a payload folder that does not hold exactly one file", async (t) => {
  const data = await dataFolder(t);
  const subject = project();
  await writePayload(join(projectWork(data, subject), "payload", "two"), { "a.json": {}, "b.json": {} });
  const { call, settle } = await server(t, tenant({}), data);
  const args = { subject, workspace, item: lakehouse, path: "request.json", payload: "two", step: 1 };
  const done = await settle(await call("write_onelake_file", args), args);
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, errors.payload_invalid.code);
});

test("create_shortcut sends the target's members and replaces a shortcut of the same name", async (t) => {
  const fake = tenant({ "fabric/378": () => json(bodyOf("fabric/378", 201, { path: "Files/sources", name: connection }), 201) });
  const subject = project();
  const { call, settle } = await server(t, fake);
  const target = { adlsGen2: { location: "https://account.dfs.core.windows.net", subpath: "/container/folder", connectionId: connection } };
  const args = { subject, workspace, item: lakehouse, path: "Files/sources", name: connection, target, step: 1 };
  const done = await settle(await call("create_shortcut", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const sent = fake.of("fabric/378")[0];
  assert.equal(sent.query.shortcutConflictPolicy, "CreateOrOverwrite");
  assert.deepEqual(sent.body, { path: "Files/sources", name: connection, target });
});

test("a refused shortcut carries Microsoft's status, error, body and request ids, redacted, to the reply and the saved outcome", async (t) => {
  const credential = "Zx9QwErTy7UiOpAsDf3GhJkL";
  const refusal = { requestId: guid(70), errorCode: "InsufficientPermissions", message: "The caller does not have permission to create a shortcut in this item.", moreDetails: [{ errorCode: "Forbidden", message: "Not allowed", relatedResource: { resourceId: lakehouse } }], clientSecret: credential, isRetriable: false };
  const fake = tenant({ "fabric/378": () => json(refusal, 403, { "x-ms-request-id": guid(71), RequestId: guid(72) }) });
  const subject = project();
  const { call, settle, data } = await server(t, fake, undefined, (value) => JSON.parse(JSON.stringify(value).replaceAll(credential, "[redacted]")));
  const target = { adlsGen2: { location: "https://account.dfs.core.windows.net", subpath: "/container/folder", connectionId: connection } };
  const args = { subject, workspace, item: lakehouse, path: "Files/sources", name: connection, target, step: 1 };
  const done = await settle(await call("create_shortcut", args), args);
  assert.equal(done.status, "failed", JSON.stringify(done));
  assert.equal(fake.of("fabric/378").length, 1);
  const expected = {
    code: errors.operation_failed.code,
    message: refusal.message,
    details: {
      http_status: 403,
      error_code: "InsufficientPermissions",
      error_message: refusal.message,
      error_text: JSON.stringify({ ...refusal, clientSecret: "[redacted]" }),
      request_ids: { "x-ms-request-id": guid(71), requestid: guid(72) },
    },
  };
  assert.deepEqual(done.error, expected);
  assert.equal(JSON.stringify(done).includes(credential), false);
  const saved = await readJson(join(projectAnswers(data, subject), "outcome.json"));
  assert.deepEqual(saved.steps[1].error, expected);
  assert.equal(JSON.stringify(saved).includes(credential), false);
});

function interrupted(tool, status, handle) {
  return { run_id: "run-1", steps: { 1: { tool, status: "running", files: [], values: {}, handle, status_tool: status, wait_seconds: 10 } } };
}

test("an interrupted job is found among the item's jobs started after it was sent, waited for, and never run again", async (t) => {
  for (const [instances, expected] of [
    [[{ id: guid(51), status: "Completed", startTimeUtc: "2026-11-27T03:00:00.0000000" }, { id: job, status: "InProgress", startTimeUtc: "2026-11-27T03:26:28.4561641" }], "completed"],
    [[{ id: guid(51), status: "Completed", startTimeUtc: "2026-11-27T03:00:00.0000000" }], "failed"],
  ]) {
    const fake = tenant({ ...jobs(["Completed"]), "fabric/367": () => json(bodyOf("fabric/367", 200, { value: instances })) });
    const data = await dataFolder(t);
    const subject = project();
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), interrupted("run_item_job", "job_status", { workspace, item: notebook, type: "Notebook", parameters: {}, after: "2026-11-27T03:26:00.000Z" }));
    const { call, settle } = await server(t, fake, data);
    const done = await settle(await call("job_status", { subject, run_id: "run-1", step: 1 }), { subject });
    assert.equal(done.status, expected, JSON.stringify(done));
    if (expected === "completed") assert.deepEqual(done.values, { status: "Completed", job });
    else assert.equal(done.error.code, errors.change_not_made.code);
    assert.equal(fake.of("fabric/370").length, 0);
  }
});

test("an interrupted job whose id was recorded is waited for without listing the item's jobs", async (t) => {
  const fake = tenant(jobs(["InProgress", "Completed"]));
  const data = await dataFolder(t);
  const subject = project();
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), interrupted("run_item_job", "job_status", { workspace, item: notebook, type: "Notebook", parameters: {}, after: "2026-11-27T03:26:00.000Z", job }));
  const { call, settle } = await server(t, fake, data);
  const done = await settle(await call("job_status", { subject, run_id: "run-1", step: 1 }), { subject });
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(fake.calls.filter((sent) => sent.id !== "fabric/368").length, 0);
});

test("an interrupted file write is completed when the lakehouse holds the payload's file and change_not_made when it holds something else", async (t) => {
  const content = { run_id: "r1" };
  for (const [held, expected] of [[content, "completed"], [{ run_id: "r0" }, "failed"]]) {
    const fake = tenant({ "onelake/15": () => json(undefined, 201), "onelake/43": () => json(held) });
    const data = await dataFolder(t);
    const subject = project();
    await writePayload(join(projectWork(data, subject), "payload", "request"), { "request.json": content });
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), interrupted("write_onelake_file", "file_status", { workspace, item: lakehouse, path: "request.json", payload: "request" }));
    const { call, settle } = await server(t, fake, data);
    const done = await settle(await call("file_status", { subject, run_id: "run-1", step: 1 }), { subject });
    assert.equal(done.status, expected, JSON.stringify(done));
    if (expected === "failed") assert.equal(done.error.code, errors.change_not_made.code);
    assert.equal(fake.of("onelake/15").length, 0);
  }
});

test("an interrupted shortcut uses only confirmed absence for change_not_made and never repeats the write", async (t) => {
  const target = { adlsGen2: { location: "https://account.dfs.core.windows.net", subpath: "/container/folder", connectionId: connection } };
  for (const [answer, expected] of [
    [() => json(bodyOf("fabric/381", 200, { path: "Files/sources", name: connection })), "completed"],
    [() => json({ errorCode: "ItemNotFound", message: "not here" }, 404), "failed"],
    [() => json({ errorCode: "EntityNotFound", moreDetails: [{ errorCode: "NotFound" }] }, 404), "uncertain"],
  ]) {
    const fake = tenant({ "fabric/378": () => json(undefined, 201), "fabric/381": answer });
    const data = await dataFolder(t);
    const subject = project();
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), interrupted("create_shortcut", "shortcut_status", { workspace, item: lakehouse, path: "Files/sources", name: connection, target }));
    const { call, settle } = await server(t, fake, data);
    const done = await settle(await call("shortcut_status", { subject, run_id: "run-1", step: 1 }), { subject });
    assert.equal(done.status, expected, JSON.stringify(done));
    if (expected === "failed") assert.equal(done.error.code, errors.change_not_made.code);
    assert.equal(fake.of("fabric/378").length, 0);
  }
});

test("OneLake PathNotFound diagnoses the read but an interrupted upload stays uncertain without a resend", async t => {
  const fake = tenant({
    "onelake/43": () => json({ error: { code: "PathNotFound", message: "missing path" } }, 404),
    "onelake/15": () => json(undefined, 201),
  });
  const data = await dataFolder(t);
  const subject = project();
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: lakehouse, path: "Files/missing/request.json", step: 1 };
  const result = await settle(await call("read_onelake_file", args), args);
  assert.equal(result.status, "failed");
  assert.equal(result.error.code, "path_not_found");
  assert.equal(result.error.details.error_code, "PathNotFound");
  await writePayload(join(projectWork(data, subject), "payload", "request"), { "request.json": { synthetic: true } });
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), interrupted("write_onelake_file", "file_status",
    { workspace, item: lakehouse, path: args.path, payload: "request" }));
  const resumed = await settle(await call("file_status", { subject, run_id: "run-1", step: 1 }), { subject });
  assert.equal(resumed.status, "uncertain");
  assert.deepEqual(fake.of("onelake/43").map(call => call.path), [1, 2].map(() => `/${workspace}/${lakehouse}/Files/missing/request.json`));
  assert.equal(fake.of("onelake/15").length, 0);
});
