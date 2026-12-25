import assert from "node:assert/strict";
import test from "node:test";
import { corpusReader } from "./support/corpus-reader.mjs";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { loadKin, loadValueSources, sourcesConfig } from "@spotultra/server-core";
import { completed, connectionHandlers, connections, context, fakeInvoker, kinDocument, kinForward, kinOperations, listHandlers, planningCorpus, rulesDocument } from "./fixtures/chains.mjs";
import { candidateRows, itemRows, runQuestions, settledRunner, tableRows, writeRows } from "./support/runs.mjs";
import { stepEntries } from "./support/plan-groups.mjs";
import { refusedAs } from "./support/refusals.mjs";

const signal = new AbortController().signal;

async function joinedCorpus(documents = {}, broken) {
  const { layout } = sourcesConfig;
  const corpus = planningCorpus({ documents });
  const supplied = Object.keys(documents).map((id) => ({ id, plane: documents[id].plane, reference_id: documents[id].spotultra_id }));
  const files = new Map(supplied.map(({ id }) => [id + "/" + layout.operation_document, JSON.stringify(documents[id])]));
  files.set(layout.rules_file, JSON.stringify(rulesDocument()));
  const loaded = await loadValueSources(async (path) => files.get(path), supplied);
  const base = corpus.layer;
  const layer = { ...loaded, operation: (id) => id === broken ? { id, file: "x", problem: "broken" } : loaded.operation(id) ?? base.operation(id) };
  return { ...corpus, layer, kin: loadKin(kinOperations, layer) };
}

async function setup(handlers, document = kinDocument(), options = {}) {
  const corpus = await joinedCorpus(document);
  const { kin } = corpus;
  const invoker = fakeInvoker(handlers);
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {}, ...(options.now === undefined ? {} : { now: options.now }) }));
  async function start(goal, answers = {}, extra = {}) {
    await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    return runner.handle({ goal, answers, ...extra }, context, options.signal ?? signal);
  }
  const call = (request) => runner.handle(request, context, signal);
  return { kin, corpus, invoker, start, call };
}

function goal(operations) {
  return { operations };
}

function every(type) {
  return { "g1/path_parameters:connectionId": { set: { where: { "connectionDetails.type": type } } } };
}

function sentTo(invoker, id) {
  return invoker.sent.filter((entry) => entry.id === id);
}

test("a list goal reads the in-kind list per parent, merges by key and reports what it could not read", async () => {
  const { kin, invoker, start, call } = await setup(connectionHandlers());
  assert.equal(kin.status, "available");
  const result = await start(goal(["fabric/70"]));
  assert.equal(result.status, "completed");
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/70", "power-bi/70", "power-bi/71", "power-bi/71", "power-bi/71"]);
  assert.deepEqual(sentTo(invoker, "power-bi/71").map((entry) => entry.values["path:gatewayId"]), ["gw-a", "gw-b", "gw-own"]);
  assert.equal(result.result.total, connections.length + 3);
  assert.equal(result.result.in_kind_only, 3);
  const [report] = result.result.in_kind;
  assert.deepEqual({ operation: report.operation, reads: report.reads, matched: report.matched, added: report.added, differing: report.differing, skipped: report.skipped, incomplete: report.incomplete },
    { operation: "power-bi/71", reads: 2, matched: 2, added: 3, differing: 1, skipped: 0, incomplete: false });
  assert.deepEqual(report.failures, [{ operation: "power-bi/71", status: "failed", input: "path_parameters:gatewayId", value: "gw-b", http_status: 401, code: "PowerBINotAuthorizedException" }]);
  assert.ok(result.notes.some((note) => note.includes("power-bi/71") && note.includes("gw-b") && note.includes("401")));
  const held = await call({ run_id: result.run_id, read: { step: "g1", offset: 0, limit: 50 } });
  const mapped = held.records.find((record) => record.id === "c-7");
  assert.deepEqual(mapped, { id: "c-7", gatewayId: "gw-own", displayName: "Docs", connectionDetails: { type: "SharePoint" } });
  assert.equal(held.records.find((record) => record.id === "c-2").displayName, "Site");
  assert.deepEqual(held.in_kind_only.map((entry) => [entry.index, entry.found_through, entry.record.id]), [[4, "power-bi/71", "c-9"], [5, "power-bi/71", "c-8"], [6, "power-bi/71", "c-7"]]);
  assert.equal(held.in_kind_only[2].record.datasourceType, "SharePointList");
  const projected = await start(goal(["fabric/70"]), {}, { select: ["response:value[].id"] });
  const page = await call({ run_id: projected.run_id, read: { step: "g1", offset: 4, limit: 2 } });
  assert.deepEqual(page.records, [{ id: "c-9" }, { id: "c-8" }]);
  assert.deepEqual(page.in_kind_only.map((entry) => entry.index), [4, 5]);
});

test("a set whose records were all found only through the other plane sends nothing and names them", async () => {
  const { invoker, start } = await setup(connectionHandlers());
  const result = await start(goal(["fabric/71"]), every("AnalysisServices"));
  assert.equal(result.status, "stopped");
  assert.equal(result.error.code, "in_kind_only");
  assert.equal(result.withheld.count, undefined);
  assert.deepEqual(tableRows(result.withheld, "id").map((target) => [target.id, target.found_through]), [["c-9", "power-bi/71"], ["c-8", "power-bi/71"]]);
  assert.match(result.withheld.reason, /power-bi\/71/u);
  assert.match(result.error.message, /2/u);
  assert.equal(result.confirmation, undefined);
  assert.equal(sentTo(invoker, "fabric/71").length, 0);
});

test("a mixed set confirms and writes its own plane's records and withholds the rest", async () => {
  const { invoker, start, call } = await setup(connectionHandlers());
  const pending = await start(goal(["fabric/71"]), every("SharePoint"));
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, 2);
  assert.equal(pending.confirmation.set.sent_to, 1);
  assert.deepEqual(pending.confirmation.set.targets.map((target) => [target.id, target.found_through ?? null, target.withheld ?? false]), [["c-2", null, false], ["c-7", "power-bi/71", true]]);
  assert.deepEqual(tableRows(pending.confirmation.withheld, "id").map((target) => target.id), ["c-7"]);
  assert.equal(pending.confirmation.set.in_kind[0].failures.length, 1);
  assert.equal(writeRows(pending).length, 1);
  assert.equal(pending.confirmation.requests, undefined);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(sentTo(invoker, "fabric/71").map((entry) => entry.values["path:connectionId"]), ["c-2"]);
  assert.deepEqual(itemRows(done).map((item) => item.outcome), ["completed", "withheld"]);
});

test("a write declared for in-kind-only records is confirmed with their origin and sent", async () => {
  const { invoker, start, call } = await setup(connectionHandlers(), kinDocument({ writes: [{ operation: "fabric/71", evidence: "test" }] }));
  const pending = await start(goal(["fabric/71"]), every("AnalysisServices"));
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.found_through), ["power-bi/71", "power-bi/71"]);
  assert.equal(pending.confirmation.withheld, undefined);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(sentTo(invoker, "fabric/71").map((entry) => entry.values["path:connectionId"]), ["c-9", "c-8"]);
});

test("an empty set says what the list holds and that the other plane was read", async () => {
  const { start } = await setup(connectionHandlers());
  const result = await start(goal(["fabric/71"]), every("Analysis Services"));
  assert.equal(result.status, "stopped");
  assert.equal(result.error.code, "empty_set");
  assert.match(result.error.message, /AnalysisServices/u);
  assert.match(result.error.message, /power-bi\/71 was also read: 3 records added, 1 reads failed/u);
});

test("a condition on a member the other plane does not supply leaves those records out and says so", async () => {
  const { start } = await setup(connectionHandlers());
  const answers = { "g1/path_parameters:connectionId": { set: { where: { connectivityType: "PersonalCloud" } } } };
  const pending = await start(goal(["fabric/71"]), answers);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, 3);
  assert.equal(pending.confirmation.set.undecided, 3);
  assert.equal(pending.confirmation.set.selected_in_kind_only, 0);
});

test("a stated id finds a record only the other plane lists; a read uses it and a write is refused", async () => {
  const byId = { "g1/path_parameters:connectionId": { id: "c-9" } };
  const reading = await setup(connectionHandlers());
  const read = await reading.start(goal(["fabric/72"]), byId);
  assert.equal(read.status, "completed");
  assert.equal(sentTo(reading.invoker, "fabric/72")[0].values["path:connectionId"], "c-9");
  const writing = await setup(connectionHandlers());
  const refused = await writing.start(goal(["fabric/71"]), byId);
  assert.equal(refused.status, "stopped");
  assert.equal(refused.error.code, "in_kind_only");
  assert.equal(sentTo(writing.invoker, "fabric/71").length, 0);
});

test("a token for an in-kind-only record keeps its origin when it is used in another run", async () => {
  const { invoker, start } = await setup(connectionHandlers());
  const asked = await start(goal(["fabric/72"]), { "g1/path_parameters:connectionId": { match: { displayName: "Nope" } } });
  assert.equal(asked.status, "needs_answer");
  const candidate = candidateRows(asked).find((entry) => entry.id === "c-9");
  assert.match(runQuestions(asked)[0].ask, /power-bi\/71 was also read: 3 records added/u);
  const refused = await start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { token: candidate.token } });
  assert.equal(refused.status, "stopped");
  assert.equal(refused.error.code, "in_kind_only");
  assert.equal(sentTo(invoker, "fabric/71").length, 0);
});

test("the reverse direction keeps only the flat list's records for the parent that was asked", async () => {
  const { invoker, start } = await setup(connectionHandlers());
  const result = await start(goal(["power-bi/71"]), { "g1/path_parameters:gatewayId": { match: { name: "A" } } });
  assert.equal(result.status, "completed");
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["power-bi/70", "power-bi/71", "fabric/70"]);
  const [report] = result.result.in_kind;
  assert.deepEqual({ operation: report.operation, matched: report.matched, added: report.added }, { operation: "fabric/70", matched: 2, added: 1 });
  assert.equal(result.result.total, 5);
});

test("a throttled in-kind read stops the run instead of being skipped", async () => {
  const { start } = await setup(connectionHandlers({ "power-bi/71": () => ({ status: "throttled", sent: true, http_status: 429, retry_after_ms: 1 }) }));
  const result = await start(goal(["fabric/70"]));
  assert.equal(result.status, "stopped");
  assert.equal(result.error.code, "throttled");
  assert.match(result.error.message, /^While reading the in-kind list power-bi\/71 for gatewayId gw-a: /u);
});

test("a refusal before anything is sent ends the fan-out and is not repeated", async () => {
  const { invoker, start } = await setup(connectionHandlers({ "power-bi/71": () => ({ status: "refused", sent: false, error: { code: "optional_sign_in_not_enabled" } }) }));
  const result = await start(goal(["fabric/70"]));
  assert.equal(result.status, "completed");
  assert.equal(sentTo(invoker, "power-bi/71").length, 1);
  const [report] = result.result.in_kind;
  assert.equal(report.failures.length, 1);
  assert.equal(report.skipped, 2);
  assert.equal(result.result.total, connections.length);
});

test("the plan names the in-kind read on its step and its digest covers the join only when used", async () => {
  const withKin = await joinedCorpus(kinDocument());
  const without = await joinedCorpus(kinDocument({ reads: [] }));
  const request = parsePlanRequest({ goal: goal(["fabric/70"]), answers: {} });
  const joined = await buildPlan(withKin, request);
  const plain = await buildPlan(without, request);
  assert.notEqual(joined.plan_sha256, plain.plan_sha256);
  const step = stepEntries(joined).find((entry) => entry.step === "g1");
  assert.deepEqual(step.in_kind, [{ group: "connections", resource: "Connections and gateway data sources", operation: "power-bi/71", name: "Gateways_GetDatasources", list: "response:value[]", also_reads: ["power-bi/70"], writes: [] }]);
  assert.ok(joined.operations.some((operation) => operation.id === "power-bi/71") && joined.operations.some((operation) => operation.id === "power-bi/70"));
  const other = parsePlanRequest({ goal: goal(["fabric/1"]), answers: {} });
  assert.equal((await buildPlan(withKin, other)).plan_sha256, (await buildPlan(without, other)).plan_sha256);
  const changed = await joinedCorpus(kinDocument({ writes: [{ operation: "fabric/71", evidence: "test" }] }));
  assert.notEqual((await buildPlan(changed, request)).plan_sha256, joined.plan_sha256);
  assert.equal((await buildPlan(changed, other)).plan_sha256, (await buildPlan(withKin, other)).plan_sha256);
  const rerouted = structuredClone(kinDocument());
  rerouted["fabric/70"].lists[0].in_kind[0].members[2].from = "response:value[].alternateName";
  assert.notEqual((await buildPlan(await joinedCorpus(rerouted), request)).plan_sha256, joined.plan_sha256);
});

test("optional list joins reject malformed entries, ambiguous keys and invalid references", async () => {
  assert.equal((await joinedCorpus()).kin.status, "absent");
  const malformed = kinDocument();
  malformed["fabric/70"].lists[0].in_kind[0].extra = true;
  const ambiguous = kinDocument();
  ambiguous["fabric/70"].lists[0].key.push("response:value[].gatewayId");
  const cases = [
    [malformed, /unknown key extra/u],
    [ambiguous, /single key/u],
    [kinDocument({ reads: [{ ...kinForward, with: { ...kinForward.with, key: "response:value[].other" } }] }), /single key/u],
    [kinDocument({ reads: [{ ...kinForward, with: { ...kinForward.with, operation: "power-bi/999" } }] }), /operation power-bi\/999 is not a live operation/u],
    [kinDocument({ reads: [{ ...kinForward, inputs: [] }] }), /required input path_parameters:gatewayId of power-bi\/71 is not filled/u],
    [kinDocument({ reads: [{ ...kinForward, members: kinForward.members.slice(1) }] }), /the key response:value\[\]\.id of fabric\/70 is not supplied/u],
    [kinDocument({ reads: [{ ...kinForward, members: [...kinForward.members, { to: "response:other.id", from: "response:value[].id" }] }] }), /member response:other\.id is not a member of the records/u],
    [kinDocument({ reads: [kinForward, kinForward] }), /joined more than once/u],
    [kinDocument({ writes: [{ operation: "fabric/72", evidence: "test" }] }), /fabric\/72 is not a write operation/u],
  ];
  for (const [document, expected] of cases) {
    const { kin } = await joinedCorpus(document);
    assert.equal(kin.status, "unavailable");
    assert.equal(kin.code, "in_kind_lists_unavailable");
    assert.match(kin.reason, expected);
    assert.deepEqual(kin.reads("fabric/70", "response:value[]"), []);
  }
  const broken = await joinedCorpus(malformed);
  await assert.rejects(buildPlan(broken, parsePlanRequest({ goal: goal(["fabric/1"]), answers: {} })), { code: "in_kind_lists_unavailable" });
});

test("without an in-kind declaration a list read is exactly the list", async () => {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(connectionHandlers());
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {} }));
  const request = { goal: goal(["fabric/70"]), answers: {} };
  await buildPlan(corpus, parsePlanRequest(request));
  const result = await runner.handle({ ...request }, context, signal);
  assert.equal(result.status, "completed");
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/70"]);
  assert.equal(result.result.total, connections.length);
  assert.equal(result.result.in_kind, undefined);
  assert.equal(completed(null).status, "completed");
});

test("a value the join does not list is not carried into the other plane's vocabulary", async () => {
  const extension = { id: "c-6", gatewayId: "gw-own", datasourceType: "Extension", datasourceName: "Usage" };
  const handlers = connectionHandlers({ "power-bi/71": (values) => values["path:gatewayId"] === "gw-own" ? completed({ value: [extension] }) : completed({ value: [] }) });
  const { start, call } = await setup(handlers);
  const listed = await start(goal(["fabric/70"]));
  assert.equal(listed.result.in_kind[0].unmapped, 1);
  const held = await call({ run_id: listed.run_id, read: { step: "g1", offset: 0, limit: 50 } });
  assert.deepEqual(held.records.find((record) => record.id === "c-6"), { id: "c-6", gatewayId: "gw-own", displayName: "Usage" });
  const answers = { "g1/path_parameters:connectionId": { set: { where: { "connectionDetails.type": "Web" } } } };
  const pending = await start(goal(["fabric/71"]), answers);
  assert.equal(pending.confirmation.set.count, 1);
  assert.equal(pending.confirmation.set.undecided, 1);
  assert.deepEqual(pending.confirmation.set.undecided_names, ["Usage"]);
});

test("an in-kind read that cannot be composed is reported for that parent and the others are still read", async () => {
  const handlers = connectionHandlers({ refuseCompose: (id, values) => id === "power-bi/71" && values["path:gatewayId"] === "gw-a" });
  const { invoker, start } = await setup(handlers);
  const result = await start(goal(["fabric/70"]));
  assert.equal(result.status, "completed");
  const [report] = result.result.in_kind;
  assert.deepEqual(report.failures.map((failure) => [failure.value, failure.status]), [["gw-a", "compose_refused"], ["gw-b", "failed"]]);
  assert.equal(report.added, 1);
  assert.deepEqual(sentTo(invoker, "power-bi/71").map((entry) => entry.values["path:gatewayId"]), ["gw-b", "gw-own"]);
});

test("a write with no set shows the in-kind reads behind its lookup in the confirmation", async () => {
  const { invoker, start, call } = await setup(connectionHandlers());
  const pending = await start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { match: { displayName: "Blob" } } });
  assert.equal(pending.status, "needs_confirmation");
  const [lookup] = pending.confirmation.in_kind_lookups;
  assert.equal(lookup.step, "g1/path_parameters:connectionId");
  assert.equal(lookup.in_kind[0].failures[0].http_status, 401);
  assert.equal(lookup.selected_in_kind_only, 0);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(sentTo(invoker, "fabric/71").map((entry) => entry.values["path:connectionId"]), ["c-1"]);
});

test("a set that fills a list input leaves in-kind-only records out of the requests and reports them", async () => {
  const { invoker, start, call } = await setup(connectionHandlers());
  const answers = { "g1/body:connections": { set: "all" } };
  const pending = await start(goal(["fabric/73"]), answers);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, 7);
  assert.equal(pending.confirmation.set.sent_to, 4);
  assert.equal(tableRows(pending.confirmation.withheld, "id").length, 3);
  assert.equal(pending.confirmation.withheld.count, undefined);
  assert.equal(writeRows(pending).length, 2);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(sentTo(invoker, "fabric/73").flatMap((entry) => entry.values["body:connections"]), ["c-1", "c-2", "c-3", "c-4"]);
  const none = await setup(connectionHandlers({ "fabric/70": () => completed({ value: [] }), "power-bi/71": (values) => completed({ value: values["path:gatewayId"] === "gw-own" ? [{ id: "c-7", gatewayId: "gw-own", datasourceType: "SharePointList" }] : [] }) }));
  const stopped = await none.start(goal(["fabric/73"]), answers);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.error.code, "in_kind_only");
  assert.equal(sentTo(none.invoker, "fabric/73").length, 0);
});

test("a value copied from a record stops the run when the other plane does not supply it", async () => {
  const declared = kinDocument({ writes: [{ operation: "fabric/74", evidence: "test" }] });
  const { invoker, start } = await setup(connectionHandlers(), declared);
  const answers = {
    "g1/path_parameters:connectionId": { set: { where: { "connectionDetails.type": "AnalysisServices" } } },
    "g1/body:note": { from_record: { set: "g1/path_parameters:connectionId", member: "connectivityType" } },
  };
  const result = await start(goal(["fabric/74"]), answers);
  assert.equal(result.status, "stopped");
  assert.equal(result.error.code, "in_kind_member_unmapped");
  assert.match(result.error.message, /connectivityType is not available for a record found only through power-bi\/71/u);
  assert.equal(sentTo(invoker, "fabric/74").length, 0);
});

test("a pause in the fan-out continues without reading the same parent again", async () => {
  const cancelled = new AbortController();
  const handlers = connectionHandlers({ "power-bi/71": (values) => { cancelled.abort(); return completed({ value: values["path:gatewayId"] === "gw-a" ? [{ id: "c-9", gatewayId: "gw-a", datasourceType: "AnalysisServices" }] : [] }); } });
  const { invoker, start, call } = await setup(handlers, kinDocument(), { signal: cancelled.signal });
  const paused = await start(goal(["fabric/70"]));
  assert.equal(paused.status, "paused");
  assert.equal(sentTo(invoker, "power-bi/71").length, 1);
  let next = paused;
  for (let turn = 0; turn < 5 && next.status === "paused"; turn += 1) next = await call({ run_id: paused.run_id, continue: true });
  assert.equal(next.status, "completed");
  assert.deepEqual(sentTo(invoker, "power-bi/71").map((entry) => entry.values["path:gatewayId"]), ["gw-a", "gw-b", "gw-own"]);
  assert.equal(sentTo(invoker, "fabric/70").length, 1);
  assert.equal(next.result.total, connections.length + 1);
});

test("a cancelled call is not turned into a skipped in-kind read", async () => {
  const controller = new AbortController();
  const handlers = connectionHandlers({ "power-bi/71": () => { controller.abort(); return { status: "failed", sent: true, http_status: 0, error: { code: "operation_cancelled" } }; } });
  const { invoker, start } = await setup(handlers, kinDocument(), { signal: controller.signal });
  const result = await start(goal(["fabric/70"]));
  assert.equal(result.status, "stopped");
  assert.equal(result.error.code, "failed");
  assert.equal(sentTo(invoker, "power-bi/71").length, 1);
});

test("a connection inventory reads each distinct gateway once and returns sources beyond gateway 50", async () => {
  const gateways = Array.from({ length: 73 }, (_, index) => ({ id: `gw-${index + 1}`, name: `Gateway ${index + 1}` }));
  const late = [gateways[50].id, gateways.at(-1).id];
  const handlers = connectionHandlers({
    "fabric/70": () => completed({ value: [{ id: "primary", gatewayId: gateways[0].id, displayName: "Primary", connectionDetails: { type: "Web" } }] }),
    "power-bi/70": () => completed({ value: gateways }),
    "power-bi/71": (values) => {
      const gatewayId = values["path:gatewayId"];
      return completed({ value: late.includes(gatewayId) ? [{ id: `source-${gatewayId}`, gatewayId, datasourceType: "Web" }] : [] });
    },
  });
  const { invoker, start, call } = await setup(handlers);
  const result = await start(goal(["fabric/70"]));
  assert.equal(result.status, "completed");
  const checked = sentTo(invoker, "power-bi/71").map((entry) => entry.values["path:gatewayId"]);
  assert.deepEqual(checked, gateways.map((gateway) => gateway.id));
  const [report] = result.result.in_kind;
  assert.deepEqual([report.reads, report.added, report.skipped], [73, 2, 0]);
  assert.equal(result.result.total, 3);
  const held = await call({ run_id: result.run_id, read: { step: "g1" } });
  assert.deepEqual(held.records.map((record) => record.id), ["primary", "source-gw-51", "source-gw-73"]);
});

test("a join whose other operation has no usable value source is shown as unavailable and the list is read alone", async () => {
  const corpus = await joinedCorpus(kinDocument(), "power-bi/71");
  assert.equal(corpus.kin.status, "available");
  const invoker = fakeInvoker(connectionHandlers());
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {} }));
  const request = { goal: goal(["fabric/70"]), answers: {} };
  const plan = await buildPlan(corpus, parsePlanRequest(request));
  assert.match(stepEntries(plan)[0].in_kind[0].unavailable, /power-bi\/71 has no usable value-source file/u);
  const result = await runner.handle({ ...request }, context, signal);
  assert.equal(result.status, "completed");
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/70"]);
  assert.match(result.result.in_kind[0].unavailable, /no usable value-source file/u);
});

test("a token from another list is refused as the target of a write", async () => {
  const { invoker, start } = await setup(connectionHandlers());
  const asked = await start(goal(["power-bi/71"]), { "g1/path_parameters:gatewayId": { match: { name: "Nope" } } });
  assert.equal(asked.status, "needs_answer");
  const [gateway] = candidateRows(asked);
  const refused = await start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { token: gateway.token } });
  assert.equal(refused.status, "stopped");
  assert.equal(refused.error.code, "token_unknown");
  assert.equal(refused.confirmation, undefined);
  assert.equal(sentTo(invoker, "fabric/71").length, 0);
  const reading = await start(goal(["fabric/72"]), { "g1/path_parameters:connectionId": { token: gateway.token } });
  assert.equal(reading.error.code, "token_unknown");
  assert.equal(sentTo(invoker, "fabric/72").length, 0);
});

test("a read goal still runs for a record whose write is withheld, and the single-record path reports it the same way", async () => {
  const { invoker, start } = await setup(connectionHandlers());
  const answers = {
    ...every("AnalysisServices"),
    "g2/path_parameters:connectionId": { same_as: "g1/path_parameters:connectionId" },
  };
  const result = await start(goal(["fabric/72", "fabric/71"]), answers);
  assert.equal(result.status, "stopped");
  assert.equal(result.error.code, "in_kind_only");
  assert.deepEqual(itemRows(result).map((item) => [item.outcome.g1, item.outcome.g2]), [["completed", "withheld"], ["completed", "withheld"]]);
  assert.deepEqual(sentTo(invoker, "fabric/72").map((entry) => entry.values["path:connectionId"]), ["c-9", "c-8"]);
  assert.equal(sentTo(invoker, "fabric/71").length, 0);
  const single = await setup(connectionHandlers());
  const byId = await single.start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { id: "c-9" } });
  assert.equal(byId.error.code, "in_kind_only");
  assert.deepEqual(tableRows(byId.withheld, "id"), [{ name: "c-9", id: "c-9", found_through: "power-bi/71" }]);
  assert.equal(byId.outcome.outcomes.g1, "withheld");
});

test("a combined list says when the other plane was not fully read, in the result and in a zero-match question", async () => {
  const partial = await setup(connectionHandlers());
  const listed = await partial.start(goal(["fabric/70"]));
  assert.equal(listed.result.list_complete, undefined);
  assert.equal(listed.result.in_kind_complete, false);
  const asked = await partial.start(goal(["fabric/72"]), { "g1/path_parameters:connectionId": { match: { displayName: "Nope" } } });
  assert.match(runQuestions(asked)[0].ask, /power-bi\/71 was also read: 3 records added, 1 reads failed/u);
  const whole = await setup(connectionHandlers({ "power-bi/71": () => completed({ value: [] }) }));
  const full = await whole.start(goal(["fabric/70"]));
  assert.equal(full.result.in_kind_complete, true);
});

test("a token in a set condition is accepted only from the list that condition names", async () => {
  const { invoker, start } = await setup({ ...listHandlers(), ...connectionHandlers() });
  const asked = await start(goal(["fabric/72"]), { "g1/path_parameters:connectionId": { match: { displayName: "Nope" } } });
  const [connection] = candidateRows(asked);
  const folder = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g1/body:items": { set: { where: { folderId: "Q1" } } } };
  const wrong = await start(goal(["fabric/3"]), { ...folder, "g1/body:items/where:folderId": { token: connection.token } });
  assert.equal(wrong.status, "stopped");
  assert.equal(wrong.error.code, "token_unknown");
  assert.equal(sentTo(invoker, "fabric/3").length, 0);
  const corpus = await joinedCorpus(kinDocument());
  const plain = { "g1/path_parameters:connectionId": { set: { where: { "connectionDetails.type": "Web" } } }, "g1/path_parameters:connectionId/where:connectionDetails.type": { token: connection.token } };
  await assert.rejects(buildPlan(corpus, parsePlanRequest({ goal: goal(["fabric/71"]), answers: plain })), refusedAs("g1/path_parameters:connectionId/where:connectionDetails.type", "a token answers only a condition whose value is a record of another"));
});

test("the corpus reader fake matches the filename and preserves document serialization", async () => {
  const file = sourcesConfig.layout.operation_document;
  for (const path of ["other.json", `./${file}`]) {
    await assert.rejects(corpusReader(file, {})(path), { message: "missing", code: "ENOENT" });
  }
  await assert.rejects(corpusReader(file, undefined)(file), { message: "missing", code: "ENOENT" });
  for (const document of ["", "{ invalid JSON", { value: [1, null, "x"] }, null, false, 0]) {
    assert.equal(await corpusReader(file, document)(file), typeof document === "string" ? document : JSON.stringify(document));
  }
  const document = { value: 1 };
  const read = corpusReader(file, document);
  document.value = 2;
  assert.equal(await read(file), '{"value":2}');
  const circular = {};
  circular.self = circular;
  await assert.rejects(corpusReader(file, circular)(file), TypeError);
});
