import assert from "node:assert/strict";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { bodyOf, dataFolder, errors, guid, json, layout, project, projectAnswers, projectWork, readJson, server, tenant, writeJson, writePayload } from "./support/harness.mjs";

const limits = layout.query_location_limits;
const workspace = guid(10);
const model = guid(20);
const operation = "0b2c1f3e-1111-4222-8333-444455556666";
const group = () => json(bodyOf("fabric/113", 200, { id: workspace, displayName: "Sales", type: "Workspace" }));
const accepted = () => json(undefined, 202, { location: `https://api.fabric.microsoft.com/v1/operations/${operation}`, "x-ms-operation-id": operation, "retry-after": "1" });

function lro(states) {
  let polls = 0;
  return {
    "fabric/91": () => json(bodyOf("fabric/91", 200, { status: states[Math.min(polls++, states.length - 1)] }), 200, { "retry-after": "1" }),
    "fabric/92": () => json(bodyOf("fabric/92", 200, { id: model, type: "SemanticModel", displayName: "Sales model", workspaceId: workspace })),
  };
}

async function payload(data, subject) {
  const work = projectWork(data, subject);
  await writePayload(join(work, "payload", "model"), { "definition.pbism": { version: "4.0" }, "definition/model.tmdl": "model Model" });
}

test("deploy_item creates the item as a long-running operation, records the operation id before it waits, and deploy_status gives the new GUID", async (t) => {
  const fake = tenant({ "fabric/581": accepted, ...lro(["Running", "Succeeded"]) });
  const data = await dataFolder(t);
  const subject = project();
  await payload(data, subject);
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, type: "SemanticModel", display_name: "Sales model", payload: "model", step: 1 };
  const first = await call("deploy_item", args);
  assert.equal(first.status, "running");
  assert.equal(first.status_tool, "deploy_status");
  const done = await settle(first, args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(done.values, { item_id: model, created: true });
  assert.equal(done.handle.operation_id, operation);
  const sent = fake.of("fabric/581")[0].body;
  assert.equal(sent.displayName, "Sales model");
  assert.deepEqual(sent.definition.parts.map((part) => [part.path, part.payloadType]), [["definition.pbism", "InlineBase64"], ["definition/model.tmdl", "InlineBase64"]]);
  assert.deepEqual(sent.definition.parts.map((part) => Buffer.from(part.payload, "base64").toString()), [JSON.stringify({ version: "4.0" }), JSON.stringify("model Model")]);
  const status = await readJson(join(projectAnswers(data, subject), model, "deploy", "status.json"));
  assert.deepEqual(status.answer, { item_id: model, type: "SemanticModel", created: true });
  assert.equal(status.run_id, first.run_id);
  assert.deepEqual(await readdir(join(data.downloads, "_raw")), []);
});

test("deploy_item streams a payload file larger than the executor's limit on a value held in memory from the payload folder", async (t) => {
  const fake = tenant({ "fabric/581": accepted, ...lro(["Succeeded"]) });
  const data = await dataFolder(t);
  const subject = project();
  const large = Buffer.alloc(3 * 1024 * 1024, "model Model\n");
  const work = projectWork(data, subject);
  await writePayload(join(work, "payload", "large"), { "definition/model.tmdl": large });
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, type: "SemanticModel", display_name: "Large model", payload: "large", step: 1 };
  const done = await settle(await call("deploy_item", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 2000));
  assert.deepEqual(fake.of("fabric/581")[0].body.definition.parts, [{ path: "definition/model.tmdl", payload: large.toString("base64"), payloadType: "InlineBase64" }]);
});

for (const [name, change, input] of [
  ["a new item without display_name", (args) => { delete args.display_name; }, "display_name"],
  ["a payload name that leaves the payload folder", (args) => { args.payload = "../outside"; }, "payload"],
]) {
  test(`deploy_item refuses ${name} before the run starts, and sends and records nothing`, async (t) => {
    const fake = tenant({ "fabric/581": accepted });
    const data = await dataFolder(t);
    const subject = project();
    await payload(data, subject);
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-0", steps: {} });
    const { call } = await server(t, fake, data);
    const args = { subject, workspace, type: "SemanticModel", display_name: "Sales model", payload: "model", step: 1 };
    change(args);
    const refused = await call("deploy_item", args);
    assert.equal(refused.error.code, errors.input_invalid.code, JSON.stringify(refused));
    assert.ok(refused.error.message.includes(input), refused.error.message);
    assert.equal(fake.calls.length, 0);
    assert.deepEqual(await readJson(join(projectAnswers(data, subject), "outcome.json")), { run_id: "run-0", steps: {} });
  });
}

const entry = (path, file) => ({ path, file });
for (const [name, listed] of [
  ["no parts.json", undefined],
  ["a parts.json that is not an object", []],
  ["parts that are not a list", { parts: {} }],
  ["no parts", { parts: [] }],
  ["a part that is not an object", { parts: ["0001.json"] }],
  ["a part without a text path", { parts: [entry(1, "0001.json")] }],
  ["a part without a text file", { parts: [entry("a.json", 1)] }],
  ["a path listed twice", { parts: [entry("a.json", "0001.json"), entry("a.json", "0002.json")] }],
  ["a file listed twice", { parts: [entry("a.json", "0001.json"), entry("b.json", "0001.json")] }],
  ["a part stored as parts.json", { parts: [entry("a.json", "parts.json")] }],
  ["an empty path", { parts: [entry("", "0001.json")] }],
  ["an absolute path", { parts: [entry("/a.json", "0001.json")] }],
  ["a path with a backslash", { parts: [entry("definition\\a.json", "0001.json")] }],
  ["a path with an empty segment", { parts: [entry("definition//a.json", "0001.json")] }],
  ["a path with a current-folder segment", { parts: [entry("./a.json", "0001.json")] }],
  ["a path with a parent segment", { parts: [entry("../a.json", "0001.json")] }],
  ["a path with a null character", { parts: [entry("a\u0000.json", "0001.json")] }],
  ["a file outside the folder", { parts: [entry("a.json", "../0001.json")] }],
  ["a file in a subfolder", { parts: [entry("a.json", "sub/0001.json")] }],
  ["a file with a backslash", { parts: [entry("a.json", "sub\\0001.json")] }],
]) {
  test(`deploy_item refuses a payload with ${name} as payload_invalid and sends nothing`, async (t) => {
    const fake = tenant({ "fabric/581": accepted });
    const data = await dataFolder(t);
    const subject = project();
    const folder = join(projectWork(data, subject), "payload", "model");
    await writePayload(folder, { "a.json": {} }, listed);
    if (listed === undefined) await rm(join(folder, "parts.json"));
    const { call, settle } = await server(t, fake, data);
    const args = { subject, workspace, type: "SemanticModel", display_name: "Sales model", payload: "model", step: 1 };
    const done = await settle(await call("deploy_item", args), args);
    assert.equal(done.error?.code, errors.payload_invalid.code, JSON.stringify(done));
    assert.equal(fake.calls.length, 0);
  });
}

test("a deploy whose work was interrupted after the tenant accepted it is settled from the operation's state and is never sent again", async (t) => {
  const fake = tenant({ "fabric/581": accepted, ...lro(["Succeeded"]) });
  const data = await dataFolder(t);
  const subject = project();
  await payload(data, subject);
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-1", steps: { 1: { tool: "deploy_item", status: "running", files: [], values: {}, handle: { workspace, type: "SemanticModel", operation_id: operation }, status_tool: "deploy_status", wait_seconds: 10 } } });
  const { call } = await server(t, fake, data);
  const settled = await call("deploy_status", { subject, run_id: "run-1", step: 1 });
  assert.equal(settled.status, "completed", JSON.stringify(settled));
  assert.equal(settled.values.item_id, model);
  assert.equal(fake.of("fabric/581").length, 0);
  assert.equal(fake.of("fabric/91").length, 1);
});

test("an interrupted deploy with no operation id is uncertain and nothing is sent", async (t) => {
  const fake = tenant({ "fabric/581": accepted });
  const data = await dataFolder(t);
  const subject = project();
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-1", steps: { 1: { tool: "deploy_item", status: "running", files: [], values: {}, handle: { workspace, type: "SemanticModel" }, status_tool: "deploy_status", wait_seconds: 10 } } });
  const { call } = await server(t, fake, data);
  const settled = await call("deploy_status", { subject, run_id: "run-1", step: 1 });
  assert.equal(settled.status, "uncertain");
  assert.equal(settled.error.code, errors.work_interrupted.code);
  assert.equal(fake.calls.length, 0);
});

test("a delete whose work was interrupted is completed when the model is gone and change_not_made when it is still there", async (t) => {
  for (const [answer, expected] of [[() => json({ error: { code: "PowerBIEntityNotFound", message: "gone" } }, 404), "completed"], [() => json(bodyOf("power-bi/164", 200, { id: model, name: "M" })), "failed"]]) {
    const fake = tenant({ "fabric/113": group, "power-bi/164": answer, "power-bi/163": () => json(undefined, 200) });
    const data = await dataFolder(t);
    const subject = project();
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-1", steps: { 2: { tool: "delete_model", status: "running", files: [], values: {}, handle: { workspace, item: model }, status_tool: "delete_status", wait_seconds: 10 } } });
    const { call } = await server(t, fake, data);
    const settled = await call("delete_status", { subject, run_id: "run-1", step: 2 });
    assert.equal(settled.status, expected);
    if (expected === "failed") assert.equal(settled.error.code, errors.change_not_made.code);
    assert.equal(fake.of("power-bi/163").length, 0);
  }
});

test("an ItemNotFound diagnostic on a personal model cannot settle or repeat an interrupted deletion", async t => {
  const fake = tenant({
    "fabric/113": () => json(bodyOf("fabric/113", 200, { id: workspace, displayName: "My workspace", type: "Personal" })),
    "power-bi/93": () => json({ error: { code: "ItemNotFound", message: "missing" } }, 404),
    "power-bi/92": () => json(undefined, 200),
  });
  const data = await dataFolder(t);
  const subject = project();
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "personal-delete", steps: {
    1: { tool: "delete_model", status: "running", files: [], values: {}, handle: { workspace, item: model }, status_tool: "delete_status", wait_seconds: 10 },
  } });
  const { call } = await server(t, fake, data);
  const settled = await call("delete_status", { subject, run_id: "personal-delete", step: 1 });
  assert.equal(settled.status, "uncertain");
  assert.equal(settled.error.code, errors.work_interrupted.code);
  assert.equal(fake.of("power-bi/93").length, 1);
  assert.equal(fake.of("power-bi/92").length, 0);
});

test("a read whose work was interrupted is made again by read_status", async (t) => {
  const fake = tenant({ "fabric/113": group, "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M" })) });
  const data = await dataFolder(t);
  const subject = project();
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-1", steps: { 1: { tool: "read_model", status: "running", files: [], values: {}, handle: { workspace, item: model }, status_tool: "read_status", wait_seconds: 10 } } });
  const { call, settle } = await server(t, fake, data);
  const again = await call("read_status", { subject, run_id: "run-1", step: 1 });
  assert.equal(again.status, "running");
  const done = await settle(again, { subject });
  assert.equal(done.status, "completed");
  assert.equal(fake.of("power-bi/164").length, 1);
});

test("a new run is refused with run_in_progress while a step of the current run is under way in this server", async (t) => {
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  const fake = tenant({ "fabric/113": group, "power-bi/164": async () => { await hold; return json(bodyOf("power-bi/164", 200, { id: model, name: "M" })); } });
  const { call, settle } = await server(t, fake);
  const subject = project();
  const args = { subject, workspace, item: model };
  const first = await call("read_model", args);
  const refused = await call("read_data_sources", args);
  assert.equal(refused.error.code, errors.run_in_progress.code);
  assert.equal(refused.run_id, first.run_id);
  const added = await call("read_data_sources", { ...args, run_id: first.run_id, step: 2 });
  assert.equal(added.status, "running");
  release();
  assert.equal((await settle(first, args)).status, "completed");
});

test("refresh_model reads the model, and for a model reported refreshable records the newest refresh before the start, picks this run's refresh by its request id, and files its status", async (t) => {
  let started = false;
  const entry = (id, status, requestId) => ({ id, status, requestId, refreshType: "ViaApi", startTime: "2026-01-01T10:00:00Z" });
  const fake = tenant({
    "fabric/113": group,
    "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "Sales model", isRefreshable: true })),
    "power-bi/183": () => json(bodyOf("power-bi/183", 200, { value: started ? [entry(6, "Completed", "req-9"), entry(5, "Completed", "old")] : [entry(5, "Completed", "old")] })),
    "power-bi/184": () => { started = true; return json(undefined, 202, { "x-ms-request-id": "req-9" }); },
  });
  const { call, settle, data } = await server(t, fake);
  const subject = project();
  const args = { subject, workspace, item: model };
  const done = await settle(await call("refresh_model", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(done.values, { status: "Completed" });
  assert.equal(done.handle.last_refresh_id, 5);
  assert.equal(done.handle.request_id, "req-9");
  const run = await readJson(join(projectAnswers(data, subject), model, "refresh", "runs", "6.json"));
  assert.deepEqual(run.answer, { status: "Completed", id: 6, requestId: "req-9", error: null, error_code: null });
  assert.equal(fake.of("power-bi/164").length, 1);
  assert.equal(fake.of("power-bi/184").length, 1);
});

for (const personal of [false, true]) {
  const ids = personal ? { read: "power-bi/93", history: "power-bi/110", start: "power-bi/111" } : { read: "power-bi/164", history: "power-bi/183", start: "power-bi/184" };
  const group = () => json(bodyOf("fabric/113", 200, { id: workspace, displayName: personal ? "My workspace" : "Sales", type: personal ? "Personal" : "Workspace" }));
  const unrefreshable = () => json(bodyOf(ids.read, 200, { id: model, name: "Sales model", isRefreshable: false }));

  test(`refresh_model sends the refresh of a model reported not refreshable without reading its history first, and completes with NotRefreshable when the service refuses it as not a model-based dataset, in ${personal ? "the personal" : "a team"} workspace`, async (t) => {
    const fake = tenant({
      "fabric/113": group,
      [ids.read]: unrefreshable,
      [ids.history]: () => json({ error: { code: "InvalidRequest", message: "This API can only be called on a Model-based dataset" } }, 415),
      [ids.start]: () => json({ error: { code: "InvalidRequest", message: "Invalid dataset. This API can only be called on a Model-based dataset" } }, 415),
    });
    const { call, settle, data } = await server(t, fake);
    const subject = project();
    const args = { subject, workspace, item: model };
    const done = await settle(await call("refresh_model", args), args);
    assert.equal(done.status, "completed", JSON.stringify(done));
    assert.deepEqual(done.values, { status: "NotRefreshable" });
    assert.deepEqual(done.files, []);
    assert.equal(done.handle.last_refresh_id, null);
    assert.deepEqual(fake.calls.map((made) => made.id), ["fabric/113", ids.read, ids.start]);
    await assert.rejects(readdir(join(projectAnswers(data, subject), model, "refresh")), { code: "ENOENT" });
  });

  test(`refresh_model refreshes a model reported not refreshable when the service accepts the refresh, as it does for a Direct Lake table it must frame, in ${personal ? "the personal" : "a team"} workspace`, async (t) => {
    let started = false;
    const entry = (id, status, requestId, refreshType) => ({ id, status, requestId, refreshType, startTime: "2026-01-01T10:00:00Z" });
    const fake = tenant({
      "fabric/113": group,
      [ids.read]: unrefreshable,
      [ids.history]: () => json(bodyOf(ids.history, 200, { value: started ? [entry(9, "Completed", "framing", "DirectLakeFraming"), entry(8, "Completed", "req-dl", "ViaApi")] : [] })),
      [ids.start]: () => { started = true; return json(undefined, 202, { "x-ms-request-id": "req-dl" }); },
    });
    const { call, settle, data } = await server(t, fake);
    const subject = project();
    const args = { subject, workspace, item: model };
    const done = await settle(await call("refresh_model", args), args);
    assert.equal(done.status, "completed", JSON.stringify(done));
    assert.deepEqual(done.values, { status: "Completed" });
    assert.equal(done.handle.last_refresh_id, null);
    assert.equal(done.handle.request_id, "req-dl");
    const run = await readJson(join(projectAnswers(data, subject), model, "refresh", "runs", "8.json"));
    assert.deepEqual(run.answer, { status: "Completed", id: 8, requestId: "req-dl", error: null, error_code: null });
    assert.deepEqual(fake.of(ids.start).map((made) => made.body), [{ notifyOption: "NoNotification" }]);
  });
}

test("a refresh refused with 415 for a model reported refreshable is a failure, not NotRefreshable", async (t) => {
  const fake = tenant({ "fabric/113": group, "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M", isRefreshable: true })), "power-bi/183": () => json(bodyOf("power-bi/183", 200, { value: [] })), "power-bi/184": () => json({ error: { code: "InvalidRequest", message: "unsupported" } }, 415) });
  const { call, settle } = await server(t, fake);
  const args = { subject: project(), workspace, item: model };
  const done = await settle(await call("refresh_model", args), args);
  assert.equal(done.status, "failed", JSON.stringify(done));
});

test("a refresh start answered 429 is the daily refresh limit", async (t) => {
  const fake = tenant({ "fabric/113": group, "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M" })), "power-bi/183": () => json(bodyOf("power-bi/183", 200, { value: [] })), "power-bi/184": () => json({ error: { code: "TooManyRequests" } }, 429) });
  const { call, settle } = await server(t, fake);
  const args = { subject: project(), workspace, item: model };
  const done = await settle(await call("refresh_model", args), args);
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, errors.daily_refresh_limit.code);
  assert.equal(done.handle.last_refresh_id, null);
});

test("run_queries clears the listed folders, files rows by their column names, files an error in place, and runs the fallbacks of a failed query", async (t) => {
  const fake = tenant({
    "fabric/113": group,
    "power-bi/177": (request) => request.body.queries[0].query === "BAD"
      ? json({ error: { code: "DatasetExecuteQueriesError", pbi_error: { details: [{ code: "DetailsMessage", detail: { type: 1, value: "Query (1, 1) The syntax for 'BAD' is incorrect." } }] } } }, 400)
      : json({ results: [{ tables: [{ rows: [{ "T[a]": 1, "[b]": "x" }] }] }] }),
  });
  const data = await dataFolder(t);
  const subject = project("interactive-reports");
  const answers = join(projectAnswers(data, subject), model, "queries");
  await writeJson(join(answers, "verify", "columns", "stale.json"), {});
  const { call, settle } = await server(t, fake, data);
  const args = {
    subject, workspace, item: model, step: 3,
    clear: ["verify/columns"],
    queries: [
      { file: "verify/columns/001.json", query: "BAD", about: "Sales[Amount]", fallback: [{ file: "verify/columns/001-001.json", query: "EVALUATE ROW(\"a\", 1)", about: "Sales[Amount] alone" }] },
      { file: "verify/columns/002.json", query: "EVALUATE ROW(\"a\", 1)", about: "Sales[Date]" },
    ],
  };
  const done = await settle(await call("run_queries", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual((await readdir(join(answers, "verify", "columns"))).sort(), ["001-001.json", "001.json", "002.json"]);
  const failedOne = await readJson(join(answers, "verify", "columns", "001.json"));
  assert.equal(failedOne.error, "Query (1, 1) The syntax for 'BAD' is incorrect.");
  assert.equal(failedOne.error_code, null);
  const rows = await readJson(join(answers, "verify", "columns", "002.json"));
  assert.deepEqual(rows.answer, [{ a: 1, b: "x" }]);
  assert.equal(typeof rows.seconds, "number");
  assert.ok(done.files.includes(join(projectAnswers(data, subject), "run", "003", "queries", "verify", "columns", "001-001.json")));
});

test("run_queries files the Analysis Services error code beside the message, from a failed request and from a failed result", async (t) => {
  const failure = (message, code) => ({ code: "DatasetExecuteQueriesError", "pbi.error": { code: "DatasetExecuteQueriesError", parameters: {}, details: [{ code: "DetailsMessage", detail: { type: 1, value: message } }, { code: "AnalysisServicesErrorCode", detail: { type: 1, value: code } }] } });
  const fake = tenant({
    "fabric/113": group,
    "power-bi/177": (request) => request.body.queries[0].query === "REFUSED"
      ? json({ error: failure("Query (1, 10) Failed to resolve name 'NoSuchTable'. It is not a valid table, variable, or function name.", "3241803821") }, 400)
      : json({ results: [{ error: failure("The query could not be folded to the data source.", "3242262754") }] }),
  });
  const data = await dataFolder(t);
  const subject = project();
  const answers = join(projectAnswers(data, subject), model, "queries");
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model, step: 1, clear: [], queries: [{ file: "refused.json", query: "REFUSED", about: "x" }, { file: "folded.json", query: "FOLDED", about: "y" }] };
  const done = await settle(await call("run_queries", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const refused = await readJson(join(answers, "refused.json"));
  assert.equal(refused.error, "Query (1, 10) Failed to resolve name 'NoSuchTable'. It is not a valid table, variable, or function name.");
  assert.equal(refused.error_code, "3241803821");
  const folded = await readJson(join(answers, "folded.json"));
  assert.equal(folded.error, "The query could not be folded to the data source.");
  assert.equal(folded.error_code, "3242262754");
  assert.equal(Object.hasOwn(folded, "answer"), false);
});

test("run_queries refuses an answer location that leaves the queries folder", async (t) => {
  const fake = tenant({ "fabric/113": group });
  const data = await dataFolder(t);
  const subject = project();
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model, step: 1, clear: [], queries: [{ file: "../../outside.json", query: "EVALUATE 1", about: "x" }] };
  const done = await settle(await call("run_queries", args), args);
  assert.equal(done.error.code, errors.query_location_invalid.code);
  assert.equal(fake.calls.length, 0);
});

for (const [name, change] of [
  ["a folder part longer than the limit", (args) => { args.queries[0].file = `${"f".repeat(limits.folder_characters + 1)}/a.json`; }],
  ["a file name longer than the limit", (args) => { args.queries[0].file = `${"a".repeat(limits.file_characters - 4)}.json`; }],
  ["a fallback file name longer than the limit", (args) => { args.queries[0].fallback = [{ file: `${"b".repeat(limits.file_characters - 4)}.json`, query: "EVALUATE 2" }]; }],
  ["a cleared folder longer than the limit", (args) => { args.clear = ["c".repeat(limits.folder_characters + 1)]; }],
]) {
  test(`run_queries refuses ${name} and sends nothing`, async (t) => {
    const fake = tenant({ "fabric/113": group });
    const data = await dataFolder(t);
    const { call, settle } = await server(t, fake, data);
    const args = { subject: project(), workspace, item: model, step: 1, clear: [], queries: [{ file: "verify/measures/001-001.json", query: "EVALUATE 1" }] };
    change(args);
    const done = await settle(await call("run_queries", args), args);
    assert.equal(done.error?.code, errors.query_location_invalid.code, JSON.stringify(done));
    assert.equal(fake.calls.length, 0);
  });
}

test("run_queries tells the agent its folder and file name limits", async (t) => {
  const { client } = await server(t, tenant({}));
  const described = (await client.listTools()).tools.find((tool) => tool.name === "run_queries").description;
  assert.ok(described.includes(`folder part may be at most ${limits.folder_characters} characters and its file name at most ${limits.file_characters}`), described);
  assert.equal(/\{query_(folder|file)_characters\}/u.test(described), false);
});

test("run_queries accepts a folder part and file name at the limits", async (t) => {
  const fake = tenant({ "fabric/113": group, "power-bi/177": () => json({ results: [{ tables: [{ rows: [] }] }] }) });
  const data = await dataFolder(t);
  const subject = project();
  const { call, settle } = await server(t, fake, data);
  const file = `${"f".repeat(limits.folder_characters)}/${"a".repeat(limits.file_characters - 5)}.json`;
  const args = { subject, workspace, item: model, step: 1, clear: ["f".repeat(limits.folder_characters)], queries: [{ file, query: "EVALUATE 1" }] };
  const done = await settle(await call("run_queries", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
});

test("configure_refresh_schedule refuses a time that is not on the hour or half hour, and otherwise sets and reads back the schedule", async (t) => {
  const schedule = { days: ["Monday", "Friday"], times: ["07:30"], enabled: true, localTimeZoneId: "UTC", notifyOption: "NoNotification" };
  const fake = tenant({ "fabric/113": group, "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M", isRefreshable: true })), "power-bi/182": () => json(undefined, 200), "power-bi/181": () => json(bodyOf("power-bi/181", 200, schedule)) });
  const { call, settle } = await server(t, fake);
  const subject = project();
  const refused = await call("configure_refresh_schedule", { subject, workspace, item: model, time: "07:15", timezone: "UTC" });
  assert.equal(refused.error.code, errors.schedule_time_invalid.code);
  const args = { subject, workspace, item: model, time: "07:30", timezone: "UTC", days: ["Monday", "Friday", "Monday"] };
  const done = await settle(await call("configure_refresh_schedule", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(fake.of("power-bi/182")[0].body.value, schedule);
  assert.deepEqual(done.handle.sent_schedule, schedule);
});

const schedules = {
  refresh: { workspace: ["power-bi/182", "power-bi/181"], personal: ["power-bi/109", "power-bi/108"], sent: { days: ["Monday", "Friday"], times: ["07:30"], enabled: true, localTimeZoneId: "UTC", notifyOption: "NoNotification" } },
  directquery: { workspace: ["power-bi/176", "power-bi/175"], personal: ["power-bi/103", "power-bi/102"], sent: { days: ["Monday", "Friday"], times: ["07:30"], localTimeZoneId: "UTC" } },
};

const modelReads = { workspace: "power-bi/164", personal: "power-bi/93" };

for (const [type, refreshable] of [["refresh", true], ["refresh", undefined], ["directquery", false]]) {
  for (const personal of [false, true]) {
    test(`configure_refresh_schedule reads the model and, with isRefreshable ${refreshable === undefined ? "absent" : refreshable}, sets and reads back the ${type} schedule in ${personal ? "the personal" : "a team"} workspace`, async (t) => {
      const place = personal ? "personal" : "workspace";
      const [setting, reading] = schedules[type][place];
      const others = Object.values(schedules).flatMap((entry) => [...entry.workspace, ...entry.personal]).filter((id) => id !== setting && id !== reading);
      const requested = { ...schedules[type].sent, times: ["07:30", "16:30"] };
      const answered = { ...requested, days: [...requested.days].reverse(), times: [...requested.times].reverse() };
      const fake = tenant({
        "fabric/113": () => json(bodyOf("fabric/113", 200, { id: workspace, displayName: personal ? "My workspace" : "Sales", type: personal ? "Personal" : "Workspace" })),
        [modelReads[place]]: () => json(bodyOf(modelReads[place], 200, { id: model, name: "M", ...(refreshable === undefined ? {} : { isRefreshable: refreshable }) })),
        [setting]: () => json(undefined, 200),
        [reading]: () => json(bodyOf(reading, 200, answered)),
        ...Object.fromEntries(others.map((id) => [id, () => json({ error: { code: "InvalidRequest", message: "not this schedule" } }, 400)])),
      });
      const { call, settle, data } = await server(t, fake);
      const subject = project();
      const args = { subject, workspace, item: model, times: ["07:30", "16:30", "07:30"], timezone: "UTC", days: ["Monday", "Friday"] };
      const done = await settle(await call("configure_refresh_schedule", args), args);
      assert.equal(done.status, "completed", JSON.stringify(done));
      assert.deepEqual(done.values, { schedule: type });
      assert.deepEqual(fake.of(setting).map((made) => made.body.value), [requested]);
      assert.equal(fake.of(reading).length, 1);
      assert.deepEqual(fake.calls.filter((made) => others.includes(made.id)), []);
      assert.deepEqual(done.handle.sent_schedule, requested);
      assert.equal(done.handle.schedule_kind, type);
      assert.deepEqual((await readJson(join(projectAnswers(data, subject), model, "refresh", "schedule.json"))).answer, answered);
    });
  }
}

test("configure_refresh_schedule refuses a schedule argument at its input schema and sends nothing", async (t) => {
  const fake = tenant({ "fabric/113": group });
  const { client } = await server(t, fake);
  const refused = await client.callTool({ name: "configure_refresh_schedule", arguments: { subject: project(), workspace, item: model, time: "07:30", timezone: "UTC", schedule: "refresh" } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /schedule/);
  assert.equal(fake.calls.length, 0);
});

test("configure_refresh_schedule validates all times before any service request", async (t) => {
  const fake = tenant({});
  const { client } = await server(t, fake);
  for (const options of [{ times: [] }, { times: "07:30" }, { time: "07:30", times: ["16:30"] }, { times: ["07:30", "16:15"] }]) {
    const reply = await client.callTool({ name: "configure_refresh_schedule", arguments: { subject: project(), workspace, item: model, timezone: "UTC", ...options } });
    assert.ok(reply.isError || JSON.parse(reply.content[0].text).error);
  }
  assert.equal(fake.calls.length, 0);
});

test("a service refusal for the full set of refresh times is reported without splitting or retrying the schedule", async (t) => {
  const times = Array.from({ length: 12 }, (_, hour) => String(hour).padStart(2, "0") + ":30");
  const fake = tenant({ "fabric/113": group,
    "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, isRefreshable: true })),
    "power-bi/182": () => json({ error: { code: "InvalidRequest", message: "Schedule exceeds capacity settings" } }, 400),
  });
  const { call, settle } = await server(t, fake);
  const args = { subject: project(), workspace, item: model, timezone: "UTC", times };
  const done = await settle(await call("configure_refresh_schedule", args), args);
  assert.equal(done.status, "failed");
  assert.match(JSON.stringify(done.error), /Schedule exceeds capacity settings/);
  assert.deepEqual(fake.of("power-bi/182").map((entry) => entry.body.value.times), [times]);
  assert.equal(fake.of("power-bi/181").length, 0);
});

test("a schedule read-back missing a requested time or containing an extra time records the mismatch without a second write", async (t) => {
  const requested = { ...schedules.refresh.sent, times: ["07:30", "16:30"] };
  for (const times of [["16:30"], ["07:30", "12:00", "16:30"]]) {
    const observed = { ...requested, times };
    const fake = tenant({ "fabric/113": group,
      "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, isRefreshable: true })),
      "power-bi/182": () => json(undefined, 200), "power-bi/181": () => json(observed),
    });
    const { call, settle, data } = await server(t, fake);
    const subject = project();
    const args = { subject, workspace, item: model, timezone: "UTC", days: requested.days, times: requested.times };
    const done = await settle(await call("configure_refresh_schedule", args), args);
    assert.equal(done.status, "failed", JSON.stringify(done));
    assert.equal(done.error.code, "schedule_mismatch");
    assert.deepEqual(done.handle.sent_schedule, requested);
    assert.deepEqual((await readJson(join(projectAnswers(data, subject), model, "refresh", "schedule.json"))).answer, observed);
    assert.deepEqual(fake.of("power-bi/182").map((entry) => entry.body.value), [requested]);
  }
});

test("a DirectQuery schedule change whose work was interrupted is settled from the DirectQuery schedule, and nothing is sent", async (t) => {
  for (const [sent, answered, expected] of [
    [schedules.directquery.sent, schedules.directquery.sent, "completed"],
    [{ ...schedules.directquery.sent, times: ["07:30", "16:30"] }, { ...schedules.directquery.sent, times: ["16:30", "07:30"] }, "completed"],
    [{ ...schedules.directquery.sent, times: ["07:30", "16:30"] }, schedules.directquery.sent, "failed"],
  ]) {
    const fake = tenant({ "fabric/113": group, "power-bi/175": () => json(bodyOf("power-bi/175", 200, answered)), "power-bi/176": () => json(undefined, 200), "power-bi/181": () => json({ error: { code: "UnsupportedMediaType", message: "not this schedule" } }, 415) });
    const data = await dataFolder(t);
    const subject = project();
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-1", steps: { 1: { tool: "configure_refresh_schedule", status: "running", files: [], values: {}, handle: { workspace, item: model, timezone: "UTC", days: ["Monday", "Friday"], time: "07:30", schedule_kind: "directquery", sent_schedule: sent }, status_tool: "schedule_status", wait_seconds: 10 } } });
    const { call } = await server(t, fake, data);
    const settled = await call("schedule_status", { subject, run_id: "run-1", step: 1 });
    assert.equal(settled.status, expected, JSON.stringify(settled));
    if (expected === "completed") assert.deepEqual(settled.values, { schedule: "directquery" });
    if (expected === "failed") assert.equal(settled.error.code, errors.change_not_made.code);
    assert.equal(fake.of("power-bi/175").length, 1);
    assert.equal(fake.of("power-bi/176").length, 0);
    assert.equal(fake.of("power-bi/181").length, 0);
  }
});

test("bind_connections binds in order and stops at the first that fails, listing the bindings made", async (t) => {
  const fake = tenant({ "fabric/585": (request) => request.body.connectionBinding.id === guid(2) ? json({ errorCode: "InvalidInput", message: "no such connection" }, 400) : json(undefined, 200) });
  const data = await dataFolder(t);
  const subject = project();
  const binding = (number) => ({ connection_id: guid(number), connectivity_type: "ShareableCloud", type: "SQL", path: `server${number};db` });
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model, run_id: undefined, step: 2, bindings: [binding(1), binding(2), binding(3)] };
  delete args.run_id;
  const done = await settle(await call("bind_connections", args), args);
  assert.equal(done.status, "failed");
  assert.deepEqual(done.values.bound, [binding(1)]);
  assert.equal(fake.of("fabric/585").length, 2);
  const filed = await readJson(join(projectAnswers(data, subject), model, "data-sources", "bindings.json"));
  assert.deepEqual(filed.answer, { bindings: [binding(1)] });
});


for (const [state, expected, requests] of [
  ["Running", "completed", ["fabric/91", "fabric/91", "fabric/92"]],
  ["Succeeded", "completed", ["fabric/91", "fabric/92"]],
  ["Failed", "failed", ["fabric/91"]],
  ["succeeded", "uncertain", ["fabric/91"]],
  [42, "uncertain", ["fabric/91"]],
]) test(`interrupted deployment recovery preserves ${state} handling and request order`, async (t) => {
  let polls = 0;
  const fake = tenant({
    ...lro(["Succeeded"]),
    "fabric/91": () => json(bodyOf("fabric/91", 200, { status: polls++ === 0 ? state : "Succeeded", error: { errorCode: "TenantFailure", message: "Tenant operation failed" } })),
  });
  const data = await dataFolder(t);
  const subject = project();
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-1", steps: { 1: { tool: "deploy_item", status: "running", files: [], values: {}, handle: { workspace, type: "SemanticModel", operation_id: operation }, status_tool: "deploy_status", wait_seconds: 10 } } });
  const { call, settle } = await server(t, fake, data);
  const args = { subject, run_id: "run-1", step: 1 };
  const done = await settle(await call("deploy_status", args), args);
  assert.equal(done.status, expected, JSON.stringify(done));
  assert.deepEqual(fake.calls.map(({ id }) => id), requests);
  if (expected === "completed") assert.deepEqual(done.values, { item_id: model, created: true });
  if (expected === "failed") assert.equal(done.error.message, "Tenant operation failed");
});
