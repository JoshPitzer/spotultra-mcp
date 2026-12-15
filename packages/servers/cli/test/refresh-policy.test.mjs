import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadOperationCorpus } from "@spotultra/server-core";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { loadRefreshPolicy } from "../dist/src/operations/refresh-policy.js";
import { bodyOf, corpusRoot, dataFolder, errors, guid, json, project, projectAnswers, readJson, server, tenant, work, writeJson } from "./support/harness.mjs";

const file = "power-bi-refresh-execution.json";
const policy = JSON.parse(readFileSync(join(corpusRoot, file)));
const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog);
const workspace = guid(10), item = guid(20);
const row = (id, requestId, status = "Completed", refreshType = "ViaApi") => ({ id, requestId, status, refreshType, startTime: "2026-01-01T00:00:00Z" });
const old = row(5, "old");

function fixture(text) {
  return { ...corpus, catalog: { ...corpus.catalog, async readText(name) {
    assert.equal(name, file);
    if (text === undefined) throw Object.assign(new Error("absent"), { code: "ENOENT" });
    return text;
  } } };
}

test("the reader requires both workspace variants and rejects malformed or incompatible refresh policies", async () => {
  const error = { code: errors.refresh_policy_invalid.code };
  for (const raw of [undefined, "bad json", "{}", JSON.stringify({ ...policy, request_id_headers: ["wrong"] })]) {
    await assert.rejects(loadRefreshPolicy(fixture(raw), checked), error);
  }
  for (const change of [
    p => { p.history.id = "startTime"; }, p => { p.history.top = 0; },
    p => { p.history.request_id = "missing"; }, p => { p.request.full.table = "missing"; },
    p => { p.request.notify = "other"; }, p => { p.request.full.type = "other"; },
    p => { p.history_completion.pending_values = ["Completed"]; },
    p => { p.history_completion.additional_failed_values = ["Cancelled"]; },
    p => { p.correlation.without_request_id = "first"; },
    p => { p.correlation.full_types = ["other"]; },
    p => { p.not_refreshable.member = "name"; },
    p => { p.daily_refresh_limit_status = 200; },
    p => { p.error_code_members = [["__proto__"]]; },
  ]) {
    const copy = structuredClone(policy);
    change(copy);
    await assert.rejects(loadRefreshPolicy(fixture(JSON.stringify(copy)), checked), error, String(change));
  }
  for (const id of ["power-bi/111", "power-bi/184", "power-bi/110", "power-bi/183", "power-bi/93", "power-bi/164"]) {
    const resolved = new Map(checked.resolved);
    resolved.delete(id);
    await assert.rejects(loadRefreshPolicy(corpus, { ...checked, resolved }), error);
  }
});

async function setup(t, { personal = false, pages, baseline = [old], header = "wanted", reported = true, handle, full = false, override }) {
  const ids = personal ? ["power-bi/93", "power-bi/110", "power-bi/111"] : ["power-bi/164", "power-bi/183", "power-bi/184"];
  let reads = 0;
  const fake = tenant({
    "fabric/113": () => json(bodyOf("fabric/113", 200, { id: workspace, displayName: "Test", type: personal ? "Personal" : "Workspace" })),
    [ids[0]]: () => json(bodyOf(ids[0], 200, { id: item, isRefreshable: reported, name: "Test" })),
    [ids[1]]: request => {
      const rows = request.query.$top === "1" ? baseline : pages[Math.min(reads++, pages.length - 1)];
      return json(bodyOf(ids[1], 200, { value: rows }));
    },
    [ids[2]]: () => json(undefined, 202, header ? { "x-ms-request-id": header } : {}),
  });
  const data = await dataFolder(t);
  const subject = project();
  const args = { subject, workspace, item, ...(full ? { full_tables: ["Sales"] } : {}) };
  if (handle) {
    const entry = { tool: "refresh_model", status: "running", files: [], values: {}, handle: { workspace, item, ...handle }, status_tool: "refresh_status", wait_seconds: 10 };
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "interrupted", steps: { 1: entry } });
  }
  const { call, settle, runtime } = await server(t, fake, data);
  if (override) runtime.environment.refreshPolicy = await loadRefreshPolicy(fixture(JSON.stringify(override)), checked);
  const first = handle ? await call("refresh_status", { subject, step: 1, run_id: "interrupted" }) : await call("refresh_model", args);
  const result = await settle(first, args);
  return { result, reads, sent: fake.of(ids[2]), history: fake.of(ids[1]) };
}

for (const personal of [true, false]) {
  test("request ID takes priority over every newer entry until the actual refresh appears, personal=" + personal, async t => {
    const other = row(6, "other");
    const { result, sent, reads } = await setup(t, { personal, pages: [[other], [row(7, "WANTED", "Unknown"), other], [row(7, "wanted", "Failed"), other]], full: true });
    assert.equal(result.status, "completed");
    assert.equal(result.values.status, "Failed");
    assert.equal(sent.length, 1);
    assert.equal(reads, 3);
    assert.equal(result.files.length, 1);
    assert.equal((await readJson(result.files[0])).answer.id, 7);
  });

  test("an initially empty history and a headerless standard refresh correlate by one new API ID, personal=" + personal, async t => {
    const { result } = await setup(t, { personal, header: null, baseline: [], pages: [[row(8, "scheduled", "Completed", "Scheduled"), row(7, "via-api")]] });
    assert.equal(result.status, "completed");
    assert.equal(result.handle.matched_id, 7);
    assert.equal((await readJson(result.files[0])).answer.requestId, "via-api");
  });
}

test("an unmatched request times out without attaching an unrelated result or starting a full refresh", async t => {
  const { result, sent, reads } = await setup(t, { pages: [[row(6, "other")]], full: true });
  assert.equal(result.status, "uncertain");
  assert.equal(reads, work.refresh_unmatched_polls);
  assert.equal(sent.length, 1);
  assert.deepEqual(result.files, []);
});

test("ambiguous, unbounded or unknown evidence cannot trigger another refresh", async t => {
  for (const options of [
    { pages: [[row(7, "wanted"), row(6, "wanted")]] },
    { header: null, pages: [[row(7, "b"), row(6, "a"), old]] },
    { header: null, pages: [[row(11, "b"), ...[10,9,8,7].map(id => row(id, "s", "Completed", "Scheduled"))]] },
    { header: null, reported: false, pages: [[old]] },
    { pages: [[row(6, "wanted", "FutureState")]] },
  ]) {
    const { result, sent } = await setup(t, { ...options, full: true });
    assert.equal(result.status, "uncertain", JSON.stringify(result));
    assert.equal(sent.length, 1);
    assert.deepEqual(result.files, []);
  }
});

test("headerless polling keeps its selected run when another API refresh appears", async t => {
  const { result } = await setup(t, { header: null, pages: [[row(6, "a", "Unknown")], [row(7, "b"), row(6, "a", "Disabled")]] });
  assert.equal(result.handle.matched_id, 6);
  assert.equal(result.values.status, "Disabled");
});

test("a restart cannot convert another request into a full-table write or adopt the wrong enhanced result", async t => {
  for (const handle of [
    { last_refresh_id: 5, request_id: "wanted", full_tables: ["Sales"] },
    { last_refresh_id: 5, request_id: "before", full_after: 6, full_request_id: "wanted", full_tables: ["Sales"] },
    { last_refresh_id: 5, matched_id: 6, full_tables: ["Sales"] },
  ]) {
    const { result, sent } = await setup(t, { handle, pages: [[row(7, "other")]] });
    assert.equal(result.status, "uncertain", JSON.stringify(result));
    assert.equal(sent.length, 0);
    assert.deepEqual(result.files, []);
  }
});

test("the current policy controls the history limit and whether ID fallback is allowed", async t => {
  const override = structuredClone(policy);
  override.history.top = 9;
  override.correlation.without_request_id = "none";
  const { result, history } = await setup(t, { override, header: null, pages: [[row(6, "new")]] });
  assert.equal(result.status, "uncertain");
  assert.deepEqual(history.map(call => call.query.$top), ["1", "9"]);
});
