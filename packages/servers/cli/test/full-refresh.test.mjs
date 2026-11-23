import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { bodyOf, dataFolder, errors, guid, json, project, projectAnswers, projectWork, readJson, server, tenant, writeJson } from "./support/harness.mjs";

const workspace = guid(10);
const model = guid(20);
const entry = (id, status, requestId, refreshType = "ViaApi") => ({ id, status, requestId, refreshType, startTime: "2026-01-01T10:00:00Z" });
const full = (tables) => ({ type: "Full", applyRefreshPolicy: false, objects: tables.map((table) => ({ table })) });

function refreshing({ personal = false, plain = "Completed", whole = "Completed", exception } = {}) {
  const ids = personal ? { read: "power-bi/93", history: "power-bi/110", start: "power-bi/111" } : { read: "power-bi/164", history: "power-bi/183", start: "power-bi/184" };
  const runs = [entry(5, "Completed", "old")];
  return {
    ids,
    runs,
    routes: {
      "fabric/113": () => json(bodyOf("fabric/113", 200, { id: workspace, displayName: personal ? "My workspace" : "Sales", type: personal ? "Personal" : "Workspace" })),
      [ids.read]: () => json(bodyOf(ids.read, 200, { id: model, name: "Sales model", isRefreshable: true })),
      [ids.history]: () => json(bodyOf(ids.history, 200, { value: [...runs].reverse() })),
      [ids.start]: (request) => {
        const enhanced = request.body?.type !== undefined;
        runs.push(enhanced ? entry(7, whole, "req-full", "ViaEnhancedApi") : { ...entry(6, plain, "req-plain"), ...(exception === undefined ? {} : { serviceExceptionJson: exception }) });
        return json(undefined, 202, { "x-ms-request-id": enhanced ? "req-full" : "req-plain" });
      },
    },
  };
}

async function requested(data, subject, request) {
  await writeJson(join(projectWork(data, subject), "request", "001-refresh_model.json"), request);
}

for (const personal of [false, true]) {
  test(`refresh_model refreshes the named tables in full with their policy not applied once the refresh completes, in ${personal ? "the personal" : "a team"} workspace`, async (t) => {
    const setup = refreshing({ personal });
    const fake = tenant(setup.routes);
    const data = await dataFolder(t);
    const subject = project();
    await requested(data, subject, { full_tables: ["Sales", "Order Lines"] });
    const { call, settle } = await server(t, fake, data);
    const args = { subject, workspace, item: model };
    const done = await settle(await call("refresh_model", args), args);
    assert.equal(done.status, "completed", JSON.stringify(done));
    assert.deepEqual(done.values, { status: "Completed", full_tables: ["Sales", "Order Lines"] });
    assert.deepEqual(fake.of(setup.ids.start).map((made) => made.body), [{ notifyOption: "NoNotification" }, full(["Sales", "Order Lines"])]);
    assert.equal(done.handle.request_id, "req-plain");
    assert.equal(done.handle.full_after, 6);
    assert.equal(done.handle.full_request_id, "req-full");
    for (const [id, requestId] of [[6, "req-plain"], [7, "req-full"]]) {
      const run = await readJson(join(projectAnswers(data, subject), model, "refresh", "runs", `${id}.json`));
      assert.deepEqual(run.answer, { status: "Completed", id, requestId, error: null, error_code: null });
    }
  });
}

test("refresh_model sends no full refresh when its own refresh does not complete", async (t) => {
  const setup = refreshing({ plain: "Failed" });
  const fake = tenant(setup.routes);
  const data = await dataFolder(t);
  const subject = project();
  await requested(data, subject, { full_tables: ["Sales"] });
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model };
  const done = await settle(await call("refresh_model", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(done.values, { status: "Failed" });
  assert.equal(fake.of(setup.ids.start).length, 1);
  assert.equal(done.handle.full_after, undefined);
});

const exceptions = [
  ["an Analysis Services code in the details", JSON.stringify({ error: { code: "ModelRefreshFailed", "pbi.error": { code: "ModelRefreshFailed", details: [{ code: "DetailsMessage", detail: { type: 1, value: "The query could not be folded." } }, { code: "AnalysisServicesErrorCode", detail: { type: 1, value: "3242262754" } }] } } }), "3242262754"],
  ["the errorCode member", JSON.stringify({ errorCode: "ModelRefresh_ShortMessage_ProcessingError", errorDescription: "We cannot access the source column 'NoSuchColumn' of delta table 'DimProduct'." }), "ModelRefresh_ShortMessage_ProcessingError"],
  ["the error code member", JSON.stringify({ error: { code: "ModelRefreshFailed", "pbi.error": { code: "ModelRefreshFailed", details: [{ code: "ModelRefresh_DataSourceErrorLabel", detail: { type: 0, value: "ModelRefreshFailed_CredentialsNotSpecified" } }] } } }), "ModelRefreshFailed"],
  ["no code at all", "not a JSON document", null],
];

for (const [carried, exception, code] of exceptions) {
  test(`a failed refresh files its service exception unchanged and its error code from ${carried}`, async (t) => {
    const setup = refreshing({ plain: "Failed", exception });
    const fake = tenant(setup.routes);
    const data = await dataFolder(t);
    const subject = project();
    const { call, settle } = await server(t, fake, data);
    const args = { subject, workspace, item: model };
    const done = await settle(await call("refresh_model", args), args);
    assert.deepEqual(done.values, { status: "Failed" });
    const run = await readJson(join(projectAnswers(data, subject), model, "refresh", "runs", "6.json"));
    assert.deepEqual(run.answer, { status: "Failed", id: 6, requestId: "req-plain", error: exception, error_code: code });
  });
}

test("refresh_model gives the full refresh's status when that refresh fails", async (t) => {
  const setup = refreshing({ whole: "Failed" });
  const fake = tenant(setup.routes);
  const data = await dataFolder(t);
  const subject = project();
  await requested(data, subject, { full_tables: ["Sales"] });
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model };
  const done = await settle(await call("refresh_model", args), args);
  assert.deepEqual(done.values, { status: "Failed", full_tables: ["Sales"] });
  assert.equal(fake.of(setup.ids.start).length, 2);
});

test("refresh_model without a request sends only its own refresh", async (t) => {
  const setup = refreshing();
  const fake = tenant(setup.routes);
  const { call, settle } = await server(t, fake);
  const args = { subject: project(), workspace, item: model };
  const done = await settle(await call("refresh_model", args), args);
  assert.deepEqual(done.values, { status: "Completed" });
  assert.deepEqual(fake.of(setup.ids.start).map((made) => made.body), [{ notifyOption: "NoNotification" }]);
});

for (const request of [{ full_tables: "Sales" }, { full_tables: ["Sales", ""] }, { full_tables: [3] }, {}]) {
  test(`refresh_model refuses a request whose full_tables is not a list of table names: ${JSON.stringify(request)}`, async (t) => {
    const setup = refreshing();
    const fake = tenant(setup.routes);
    const data = await dataFolder(t);
    const subject = project();
    await requested(data, subject, request);
    const { call, settle } = await server(t, fake, data);
    const args = { subject, workspace, item: model };
    const refused = await settle(await call("refresh_model", args), args);
    assert.equal(refused.status, "failed", JSON.stringify(refused));
    assert.equal(refused.error.code, errors.request_invalid.code);
    assert.equal(fake.calls.length, 0);
  });
}

test("a refresh step interrupted after its own refresh completed starts the full refresh it never sent, and one interrupted after sending it is settled from the history", async (t) => {
  for (const [handle, sentBefore] of [[{ workspace, item: model, last_refresh_id: 5, request_id: "req-plain" }, 0], [{ workspace, item: model, last_refresh_id: 5, request_id: "req-plain", full_after: 6, full_request_id: "req-full" }, 1]]) {
    const setup = refreshing();
    setup.runs.push(entry(6, "Completed", "req-plain"));
    if (sentBefore) setup.runs.push(entry(7, "Completed", "req-full", "ViaEnhancedApi"));
    const fake = tenant(setup.routes);
    const data = await dataFolder(t);
    const subject = project();
    await requested(data, subject, { full_tables: ["Sales"] });
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), {
      run_id: "run-1",
      steps: { 1: { tool: "refresh_model", status: "running", files: [], values: {}, handle, status_tool: "refresh_status", wait_seconds: 10 } },
    });
    const { call, settle } = await server(t, fake, data);
    const args = { subject, run_id: "run-1", step: 1 };
    const first = await call("refresh_status", args);
    const done = first.status === "running" ? await settle(first, { subject, workspace, item: model, run_id: "run-1", step: 1 }) : first;
    assert.equal(done.status, "completed", JSON.stringify(done));
    assert.deepEqual(done.values, { status: "Completed", full_tables: ["Sales"] });
    assert.deepEqual(fake.of(setup.ids.start).map((made) => made.body), sentBefore ? [] : [full(["Sales"])]);
  }
});
