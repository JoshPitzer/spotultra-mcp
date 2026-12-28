import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { digestHex, executorSettings, loadOperationCorpus } from "@spotultra/server-core";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { loadRefreshPolicy } from "../dist/src/operations/refresh-policy.js";
import { bodyOf, corpusRoot, dataFolder, errors, guid, json, project, projectAnswers, readJson, server, tenant, work, writeJson } from "./support/harness.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog, []);
const workspace = guid(10), item = guid(20);
const row = (id, requestId, status = "Completed", refreshType = "ViaApi") => ({ id, requestId, status, refreshType, startTime: "2026-01-01T00:00:00Z" });
const old = row(5, "old");
const wanted = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

const { read_model: model, start_refresh: start, refresh_history: history } = checked.operations;
const statedDelay = checked.resolved.get(start.workspace.id).contract.recovery.read.pollDelaySeconds * work.second_ms;
const unmatchedWaits = delay => Array(Math.ceil(work.refresh_unmatched_wait_ms / delay)).fill(delay);
const invalid = { code: errors.refresh_policy_invalid.code };

function fixture(id, change) {
  const resolved = new Map(checked.resolved);
  const original = resolved.get(id);
  const contract = structuredClone(original.contract);
  change(contract.sourceDocument.refresh, contract);
  resolved.set(id, { ...original, contract });
  return { ...checked, resolved };
}

test("each refresh role has one workspace declaration and a personal reference to that same role", async () => {
  for (const [role, binding] of [["model", model], ["start", start], ["history", history]]) {
    const owner = checked.resolved.get(binding.workspace.id).contract;
    const reference = checked.resolved.get(binding.personal.id).contract.sourceDocument.refresh;
    assert.equal(owner.sourceDocument.refresh.role, role);
    assert.deepEqual(structuredClone(reference), { role, from: { plane: owner.plane, spotultra_id: owner.spotultraId } });
    for (const { id } of [binding.workspace, binding.personal]) {
      const resolved = new Map(checked.resolved);
      resolved.delete(id);
      await assert.rejects(loadRefreshPolicy(corpus, { ...checked, resolved }), invalid, id);
      for (const raw of [undefined, "invalid", {}, { role: "other" }]) {
        const changed = fixture(id, (_, contract) => { contract.sourceDocument.refresh = raw; });
        await assert.rejects(loadRefreshPolicy(corpus, changed), invalid, id);
      }
    }
    for (const change of [
      p => { delete p.from; },
      p => { p.from.spotultra_id = binding.personal.id.split("/")[1]; },
      p => { p.from.spotultra_id = (role === "start" ? history : start).workspace.id.split("/")[1]; },
      p => { p.role = role === "history" ? "start" : "history"; },
      p => { p.from.extra = true; },
      (_, contract) => { contract.sourceDocument.refresh = structuredClone(owner.sourceDocument.refresh); },
    ]) await assert.rejects(loadRefreshPolicy(corpus, fixture(binding.personal.id, change)), invalid, role + " " + change);
  }
});

test("a missing personal binding or repeated workspace binding cannot stand in for a personal operation", async () => {
  for (const key of ["read_model", "start_refresh", "refresh_history"]) {
    const { workspace } = checked.operations[key];
    for (const replacement of [{ workspace }, { workspace, personal: workspace }]) {
      const operations = { ...checked.operations, [key]: replacement };
      await assert.rejects(loadRefreshPolicy(corpus, { ...checked, operations }), invalid, key);
    }
  }
});

test("the reader rejects malformed or incompatible refresh declarations on the owning contracts", async () => {
  for (const [binding, change] of [
    [model, p => { p.member = "name"; }],
    [model, p => { p.value = "false"; }],
    [start, p => { p.request_id_headers = ["wrong"]; }],
    [start, p => { p.request.full.table = "missing"; }],
    [start, p => { p.request.notify = "other"; }],
    [start, p => { p.request.full.type = "other"; }],
    [start, p => { p.daily_refresh_limit_status = 200; }],
    [history, p => { p.history.id = "startTime"; }],
    [history, p => { p.history.top = 0; }],
    [history, p => { p.history.request_id = "missing"; }],
    [history, p => { p.history_completion.pending_values = ["Completed"]; }],
    [history, p => { p.history_completion.pending_values = ["UnlistedState"]; }],
    [history, p => { p.history_completion.additional_failed_values = ["Cancelled"]; }],
    [history, p => { p.correlation.without_request_id = "first"; }],
    [history, p => { p.correlation.full_types = ["other"]; }],
    [history, p => { p.error_code_members = [["__proto__"]]; }],
  ]) await assert.rejects(loadRefreshPolicy(corpus, fixture(binding.workspace.id, change)), invalid, String(change));
});

test("each start must track its own execution details and matching completion states", async () => {
  for (const [variant, other] of [[start.workspace, start.personal], [start.personal, start.workspace]]) {
    const read = checked.resolved.get(variant.id).contract.recovery.read;
    const wrong = checked.resolved.get(other.id).contract.recovery.read;
    for (const change of [
      (_, contract) => { delete contract.recovery; },
      (_, contract) => { contract.recovery.read.spotultraId = wrong.spotultraId; },
      (_, contract) => { contract.recovery.read.completion.path = "response:missing"; },
      (_, contract) => { contract.recovery.read.completion.failedValues.pop(); },
    ]) await assert.rejects(loadRefreshPolicy(corpus, fixture(variant.id, change)), invalid, variant.id + " " + change);

    const { catalog } = corpus;
    const id = "power-bi/" + read.spotultraId;
    const entry = catalog.entry(id);
    const original = JSON.parse(await catalog.readText(entry.contract_path, 1048576));
    for (const change of [
      variants => { variants.find(v => v.status === 200).members.find(m => m.name === "status").name = "missing"; },
      variants => { variants.find(v => v.status === 202).lifecycle.read.spotultra_id = wrong.spotultraId; },
      variants => { variants.find(v => v.status === 202).lifecycle.read.completion.failed_values.pop(); },
    ]) {
      const detail = structuredClone(original);
      change(detail.response.variants);
      const text = JSON.stringify(detail);
      const alternate = {
        ...catalog,
        entry: key => key === id ? { ...entry, contract_sha256: digestHex(text) } : catalog.entry(key),
        readText: (path, max) => path === entry.contract_path ? Promise.resolve(text) : catalog.readText(path, max),
      };
      await assert.rejects(loadRefreshPolicy({ ...corpus, catalog: alternate }, checked), invalid, id + " " + change);
    }
  }
});

async function setup(t, { personal = false, pages, baseline = [old], header = wanted, reported = true, handle, full = false, override }) {
  const ids = personal ? ["power-bi/93", "power-bi/110", "power-bi/111"] : ["power-bi/164", "power-bi/183", "power-bi/184"];
  let reads = 0;
  const waits = [];
  const fake = tenant({
    "fabric/113": () => json(bodyOf("fabric/113", 200, { id: workspace, displayName: "Test", type: personal ? "Personal" : "Workspace" })),
    [ids[0]]: () => json(bodyOf(ids[0], 200, { id: item, isRefreshable: reported, name: "Test" })),
    [ids[1]]: request => {
      const rows = request.query.$top === "1" ? baseline : pages[Math.min(reads++, pages.length - 1)];
      return json(bodyOf(ids[1], 200, { value: rows }));
    },
    [ids[2]]: () => json(undefined, 202, header ? { requestid: header } : {}),
  });
  const data = await dataFolder(t);
  const subject = project();
  const args = { subject, workspace, item, ...(full ? { full_tables: ["Sales"] } : {}) };
  if (handle) {
    const entry = { tool: "refresh_model", status: "running", files: [], values: {}, handle: { workspace, item, ...handle }, status_tool: "refresh_status", wait_seconds: 10 };
    await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "interrupted", steps: { 1: entry } });
  }
  const { call, settle, runtime } = await server(t, fake, data, undefined, async delay => { waits.push(delay); });
  if (override) runtime.environment.refreshPolicy = await loadRefreshPolicy(corpus, override);
  const first = handle ? await call("refresh_status", { subject, step: 1, run_id: "interrupted" }) : await call("refresh_model", args);
  const result = await settle(first, args);
  return { result, reads, waits, sent: fake.of(ids[2]), history: fake.of(ids[1]) };
}

for (const personal of [true, false]) {
  test("request ID takes priority over every newer entry until the actual refresh appears, personal=" + personal, async t => {
    const other = row(6, "other");
    const { result, sent, reads } = await setup(t, { personal, pages: [[other], [row(7, wanted.toUpperCase(), "Unknown"), other], [row(7, wanted, "Failed"), other]], full: true });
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

test("a start whose reply names no usable refresh falls back to the one new API entry", async t => {
  const { result } = await setup(t, { header: "not-an-id", pages: [[row(6, "via-api"), old]] });
  assert.equal(result.status, "completed");
  assert.equal(result.handle.request_id, null);
  assert.equal(result.handle.matched_id, 6);
});

test("an unmatched request times out without attaching an unrelated result or starting a full refresh", async t => {
  const { result, sent, reads, waits } = await setup(t, { pages: [[row(6, "other")]], full: true });
  assert.equal(result.status, "uncertain");
  assert.deepEqual(waits, unmatchedWaits(statedDelay));
  assert.equal(reads, waits.length);
  assert.equal(sent.length, 1);
  assert.deepEqual(result.files, []);
});

test("the time an unmatched request is looked for holds at any delay between reads, stated by the contract or not", async t => {
  for (const [seconds, delay] of [[1, work.second_ms], [undefined, executorSettings.lifecycle.default_delay_ms]]) {
    const override = fixture(start.workspace.id, (_, contract) => { contract.recovery.read.pollDelaySeconds = seconds; });
    const { result, reads, waits } = await setup(t, { override, pages: [[row(6, "other")]] });
    assert.equal(result.status, "uncertain");
    assert.deepEqual(waits, unmatchedWaits(delay));
    assert.equal(reads, waits.length);
    assert.ok(reads > unmatchedWaits(statedDelay).length);
  }
});

test("a refresh seen in the history starts the time an unmatched request is looked for again", async t => {
  const other = [row(6, "other")];
  const { result, reads, waits } = await setup(t, { pages: [other, [row(7, wanted, "Unknown")], other] });
  assert.equal(result.status, "uncertain");
  assert.deepEqual(waits, [statedDelay, statedDelay, ...unmatchedWaits(statedDelay)]);
  assert.equal(reads, waits.length);
});

test("ambiguous, unbounded or unknown evidence cannot trigger another refresh", async t => {
  for (const options of [
    { pages: [[row(7, wanted), row(6, wanted)]] },
    { header: null, pages: [[row(7, "b"), row(6, "a"), old]] },
    { header: null, pages: [[row(11, "b"), ...[10,9,8,7].map(id => row(id, "s", "Completed", "Scheduled"))]] },
    { header: null, reported: false, pages: [[old]] },
    { pages: [[row(6, wanted, "FutureState")]] },
  ]) {
    const { result, sent } = await setup(t, { ...options, full: true });
    assert.equal(result.status, "uncertain", JSON.stringify(result));
    assert.equal(sent.length, 1);
    assert.deepEqual(result.files, []);
  }
});

test("the refresh history is read at the delay the start contract states", async t => {
  const { result, reads, waits } = await setup(t, { pages: [[row(6, wanted, "Unknown")], [row(6, wanted)]] });
  assert.equal(result.status, "completed");
  assert.equal(reads, 2);
  assert.deepEqual(waits, [statedDelay, statedDelay]);
});

test("headerless polling keeps its selected run when another API refresh appears", async t => {
  const { result } = await setup(t, { header: null, pages: [[row(6, "a", "Unknown")], [row(7, "b"), row(6, "a", "Disabled")]] });
  assert.equal(result.handle.matched_id, 6);
  assert.equal(result.values.status, "Disabled");
});

test("a restart cannot convert another request into a full-table write or adopt the wrong enhanced result", async t => {
  for (const handle of [
    { last_refresh_id: 5, request_id: wanted, full_tables: ["Sales"] },
    { last_refresh_id: 5, request_id: "before", full_after: 6, full_request_id: wanted, full_tables: ["Sales"] },
    { last_refresh_id: 5, matched_id: 6, full_tables: ["Sales"] },
  ]) {
    const { result, sent } = await setup(t, { handle, pages: [[row(7, "other")]] });
    assert.equal(result.status, "uncertain", JSON.stringify(result));
    assert.equal(sent.length, 0);
    assert.deepEqual(result.files, []);
  }
});

test("the current policy controls the history limit and whether ID fallback is allowed", async t => {
  const override = fixture(history.workspace.id, declaration => {
    declaration.history.top = 9;
    declaration.correlation.without_request_id = "none";
  });
  for (const personal of [true, false]) {
    const { result, history: calls } = await setup(t, { personal, override, header: null, pages: [[row(6, "new")]] });
    assert.equal(result.status, "uncertain");
    assert.deepEqual(calls.map(call => call.query.$top), ["1", "9"]);
  }
});
