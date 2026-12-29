import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { candidateRows, restartFolder, runQuestions, settledRun, writeRows } from "./support/runs.mjs";
import { inputOf, optionalOf, plannedReply, questionOf } from "./support/plan-groups.mjs";

const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const value = (stated) => ({ value: stated });
const from = (step, member) => ({ returned: { step, member } });
const home = { match: { name: "Home" } };
const homeWorkspace = { match: { displayName: "Home" } };
const source = (number, name = `Source ${number}`) => ({ name, datasourceType: "Sql", gatewayId: id(100 + number), datasourceId: id(200 + number) });
const report = (number, name = `Report ${number}`) => ({ id: id(number), name, displayName: name, reportType: "PaginatedReport", type: "Report", description: "", workspaceId: id(1) });
const credentials = {
  credentialType: "OAuth2", credentials: "", encryptedConnection: "Encrypted", encryptionAlgorithm: "None", privacyLevel: "Organizational", useCallerAADIdentity: true, useEndUserOAuth2Credentials: false,
};
const credentialAnswers = (step) => Object.fromEntries(Object.entries(credentials).map(([name, stated]) => [`${step}/body:credentialDetails.${name}`, value(stated)]));
const reading = (step) => ({ [`${step}/path_parameters:groupId`]: home, [`${step}/path_parameters:reportId`]: { match: { name: "Report 7" } } });
const taking = (step, producer, [gateway, datasource] = ["value[].gatewayId", "value[].datasourceId"]) => ({
  ...credentialAnswers(step), [`${step}/path_parameters:gatewayId`]: from(producer, gateway), [`${step}/path_parameters:datasourceId`]: from(producer, datasource),
});
const update = { operations: ["power-bi/211", "power-bi/127"] };
const hour = 3_600_000;
const updated = (number) => `/v1.0/myorg/gateways/${id(100 + number)}/datasources/${id(200 + number)}`;

const folder = (number, displayName) => ({ id: id(number), displayName, workspaceId: id(1) });

function service({ sources = [source(1)], items = [], folders = [folder(50, "Archive")], workspaces = [{ id: id(1), displayName: "Home", type: "Workspace", description: "" }], reports = [report(7)], tags = [] } = {}) {
  const calls = [];
  const state = { sources, items };
  const fetch = async (url, init = {}) => {
    const { pathname } = new URL(String(url));
    const method = init.method ?? "GET";
    const text = init.body ? await new Response(init.body).text() : "";
    calls.push({ method, path: pathname, ...(text ? { body: JSON.parse(text) } : {}) });
    if (method !== "GET") {
      if (pathname.endsWith("/bulkCreateTags")) return json({ tags }, 201);
      if (method === "PATCH" || pathname.endsWith("/bulkMove")) return json({ value: [] });
      const { definition: _definition, ...record } = JSON.parse(text);
      return json({ description: "", type: "Workspace", ...record, id: id(900 + calls.length), workspaceId: id(1) }, 201);
    }
    if (pathname.endsWith("/groups")) return json({ value: [{ id: id(1), name: "Home", type: "Workspace", isReadOnly: false, isOnDedicatedCapacity: true }] });
    if (pathname.endsWith("/workspaces")) return json({ value: workspaces });
    if (/\/v1\/workspaces\/[^/]+$/u.test(pathname)) return json(workspaces.find((entry) => pathname.endsWith(entry.id)));
    if (pathname.endsWith("/datasources")) return json({ value: typeof state.sources === "function" ? state.sources(pathname) : state.sources });
    if (pathname.endsWith("/reports")) return json({ value: reports });
    if (pathname.endsWith("/folders")) return json({ value: folders });
    if (pathname.endsWith("/items")) return json({ value: state.items });
    return json({ errorCode: "NotFound", message: pathname }, 404);
  };
  const sent = () => calls.filter((call) => call.method !== "GET");
  const reads = (end) => calls.filter((call) => call.method === "GET" && call.path.endsWith(end)).length;
  return { fetch, calls, state, sent, reads };
}

function approving(run) {
  return async (reply) => {
    let current = reply;
    while (current.status === "needs_confirmation") current = await run({ run_id: current.run_id, confirm: current.confirmation.digest });
    return current;
  };
}

async function started(t, options, extra) {
  const api = service(options);
  const runtime = await corpusRuntime(t, api.fetch, extra);
  const run = (request) => settledRun(runtime, request, signal);
  return { api, runtime, run, approve: approving(run) };
}

async function reopened(t, prefix, options) {
  const restart = await restartFolder(t, prefix);
  const api = service(options);
  const open = async () => { await restart.runtime?.close(); restart.runtime = await corpusRuntime(t, api.fetch, { runs_root: restart.root }); };
  const run = (request) => settledRun(restart.runtime, request, signal);
  return { api, open, run, approve: approving(run) };
}

async function filled(t, text) {
  const folder = await mkdtemp(join(tmpdir(), "returned-text-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "variables.json");
  await writeFile(path, "{\"server\":\"<SOURCE>\"}");
  return { "g2/path_parameters:workspaceId": homeWorkspace, "g2/body:displayName": value("Settings"), "g2/body:definition.parts": { each: [{ path: "variables.json", payload: { file: { path, fill: { "<SOURCE>": text } } } }] } };
}

test("the plan offers the field of an earlier list that holds the ID an input needs, and fills in nothing by itself", async (t) => {
  const { runtime, run, approve, api } = await started(t);
  const { internal: asked, reply } = await plannedReply(runtime, { goal: update, answers: { ...reading("g1"), ...credentialAnswers("g2") } });
  const offers = Object.fromEntries(["gatewayId", "datasourceId"].map((name) => [`g2/path_parameters:${name}`, questionOf(reply, `g2/path_parameters:${name}`).form.returned]));
  assert.deepEqual(offers, { "g2/path_parameters:gatewayId": [{ step: "g1", member: "value[].gatewayId" }], "g2/path_parameters:datasourceId": [{ step: "g1", member: "value[].datasourceId" }] });
  assert.equal(inputOf(asked, "g2/path_parameters:gatewayId").state, "unresolved");
  const copied = Object.fromEntries(Object.entries(offers).map(([ref, [offer]]) => [ref, { returned: offer }]));
  const done = await approve(await run({ goal: update, answers: { ...reading("g1"), ...credentialAnswers("g2"), ...copied } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.path), [updated(1)]);
});

test("an ID the earlier read was itself asked for is not offered back", async (t) => {
  const { runtime } = await started(t);
  const { reply } = await plannedReply(runtime, { goal: { operations: ["fabric/343", "fabric/304"] }, answers: { "g1/path_parameters:workspaceId": homeWorkspace, "g2/body:displayName": value("Notes") } });
  const asked = questionOf(reply, "g2/path_parameters:workspaceId") ?? optionalOf(reply).find((row) => row.ref === "g2/path_parameters:workspaceId");
  assert.equal(asked?.form?.returned, undefined, JSON.stringify(asked));
});

for (const [name, members] of [["a field of the list", ["value[].gatewayId", "value[].datasourceId"]], ["a field with a position", ["value[0].gatewayId", "value[1].datasourceId"]], ["a field by its own name", ["gatewayId", "datasourceId"]]]) {
  test(`the only record returned fills inputs that take one value, given as ${name}`, async (t) => {
    const { api, run, approve } = await started(t);
    const pending = await run({ goal: update, answers: { ...reading("g1"), ...taking("g2", "g1", members) } });
    assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
    assert.equal(new URL(writeRows(pending)[0].url).pathname, updated(1));
    assert.equal((await approve(pending)).status, "completed");
    assert.deepEqual(api.sent().map((call) => call.path), [updated(1)]);
  });
}

test("records without a value needed are passed over, and records that say the same count once", async (t) => {
  for (const sources of [[source(1), { name: "Bare", datasourceType: "Web" }], [source(1), { ...source(1), name: "Again" }]]) {
    const { api, run, approve } = await started(t, { sources });
    assert.equal((await approve(await run({ goal: update, answers: { ...reading("g1"), ...taking("g2", "g1") } }))).status, "completed");
    assert.deepEqual(api.sent().map((call) => call.path), [updated(1)]);
  }
});

test("several records are one question, and the record chosen fills every input taken from the list", async (t) => {
  for (const answer of [(rows) => ({ token: rows[1].token }), () => ({ match: { name: "Source 2" } })]) {
    const { api, run, approve } = await started(t, { sources: [source(1), source(2)] });
    const open = await run({ goal: update, answers: { ...reading("g1"), ...taking("g2", "g1") } });
    assert.equal(open.status, "needs_answer", JSON.stringify(open.error));
    assert.deepEqual(runQuestions(open).map((question) => question.ref), ["g1/list"]);
    const rows = candidateRows(open, "g1/list");
    assert.deepEqual(rows.map((row) => row.name), ["Source 1", "Source 2"]);
    const done = await approve(await run({ run_id: open.run_id, answers: { "g1/list": answer(rows) } }));
    assert.deepEqual([done.status, done.run_id], ["completed", open.run_id], JSON.stringify(done.error));
    assert.deepEqual(api.sent().map((call) => call.path), [updated(2)]);
    assert.equal(api.reads("/datasources"), 1);
  }
});

test("an answer that names none of the records leaves the question open", async (t) => {
  const { api, run, approve } = await started(t, { sources: [source(1), source(2)] });
  const open = await run({ goal: update, answers: { ...reading("g1"), ...taking("g2", "g1") } });
  await assert.rejects(run({ run_id: open.run_id, answers: { "g1/list": { token: "0".repeat(32) } } }), { code: "run_answers_refused" });
  await assert.rejects(run({ run_id: open.run_id, answers: { "g1/list": { match: { name: "Source 9" } } } }), { code: "run_answers_refused" });
  const [first] = candidateRows(open, "g1/list");
  assert.equal((await approve(await run({ run_id: open.run_id, answers: { "g1/list": { token: first.token } } }))).status, "completed");
  assert.deepEqual(api.sent().map((call) => call.path), [updated(1)]);
});

test("a question about returned records comes before the writes that follow the read, and after a write already sent the run still goes on", async (t) => {
  const create = { "g2/body:displayName": value("Next") };
  const before = await started(t, { sources: [source(1), source(2)] });
  const early = await before.run({ goal: { operations: ["power-bi/211", "fabric/107", "power-bi/127"] }, answers: { ...reading("g1"), ...create, ...taking("g3", "g1") } });
  assert.deepEqual([early.status, before.api.sent().length], ["needs_answer", 0]);
  const after = await started(t, { sources: [source(1), source(2)] });
  const goal = { operations: ["fabric/107", "power-bi/211", "power-bi/127"] };
  const late = await after.approve(await after.run({ goal, answers: { "g1/body:displayName": value("First"), ...reading("g2"), ...taking("g3", "g2") } }));
  assert.deepEqual([late.status, after.api.sent().length], ["needs_answer", 1], JSON.stringify(late.error));
  const done = await after.approve(await after.run({ run_id: late.run_id, answers: { "g2/list": { token: candidateRows(late, "g2/list")[1].token } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(after.api.sent().map((call) => call.path), ["/v1/workspaces", updated(2)]);
});

test("the same read placed twice is asked about twice, once for each record wanted", async (t) => {
  const { api, run, approve } = await started(t, { sources: [source(1), source(2)] });
  let reply = await run({ goal: { operations: ["power-bi/211", "power-bi/211", "power-bi/127", "power-bi/127"] }, answers: { ...reading("g1"), ...reading("g2"), ...taking("g3", "g1"), ...taking("g4", "g2") } });
  for (const [ref, index] of [["g1/list", 0], ["g2/list", 1]]) {
    assert.deepEqual(runQuestions(reply).map((question) => question.ref), [ref], JSON.stringify(reply.error));
    reply = await run({ run_id: reply.run_id, answers: { [ref]: { token: candidateRows(reply, ref)[index].token } } });
  }
  assert.equal((await approve(reply)).status, "completed");
  assert.deepEqual(api.sent().map((call) => call.path), [updated(1), updated(2)]);
});

test("in a run over several records, only the record with several sources is asked about", async (t) => {
  const reports = [report(7), report(8)];
  const sources = (path) => path.includes(id(8)) ? [source(1), source(2)] : [source(3)];
  const { api, run, approve } = await started(t, { reports, sources });
  const open = await run({ goal: update, answers: { "g1/path_parameters:groupId": home, "g1/path_parameters:reportId": { set: "all" }, ...taking("g2", "g1") } });
  assert.equal(open.status, "needs_answer", JSON.stringify(open.error));
  assert.match(runQuestions(open)[0].ask, /Report 8/u);
  const done = await approve(await run({ run_id: open.run_id, answers: { "g1/list": { token: candidateRows(open, "g1/list")[1].token } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.path).sort(), [updated(2), updated(3)].sort());
});

for (const stages of [0, 2]) {
  test(`a record that gets no write is neither asked about nor waited for when its list returns ${stages}`, async (t) => {
    const pipeline = (number, displayName) => ({ id: id(number), displayName, description: "" });
    const sent = [];
    const runtime = await corpusRuntime(t, async (url, init = {}) => {
      const { pathname } = new URL(String(url));
      if (init.method === "PATCH") { sent.push(pathname); return json({ id: id(500), order: 0, displayName: "Next", isPublic: false }); }
      if (pathname.endsWith("/v1/deploymentPipelines")) return json({ value: [pipeline(301, "Own")] });
      if (pathname.endsWith("/myorg/pipelines")) return json({ value: [pipeline(301, "Own"), pipeline(302, "Foreign")] });
      const count = pathname.includes(id(302)) ? stages : 1;
      return json({ value: Array.from({ length: count }, (_, index) => ({ id: id(500 + index), order: index, displayName: `Stage ${index}`, description: "", isPublic: false })) });
    });
    const run = (request) => settledRun(runtime, request, signal);
    const pending = await run({ goal: { operations: ["fabric/38", "fabric/40"] }, answers: { "g1/path_parameters:deploymentPipelineId": { set: "all" }, "g2/path_parameters:deploymentPipelineId": { same_as: "g1/path_parameters:deploymentPipelineId" }, "g2/path_parameters:stageId": from("g1", "value[].id"), "g2/body:displayName": value("Next") } });
    assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
    assert.equal((await run({ run_id: pending.run_id, confirm: pending.confirmation.digest })).status, "completed");
    assert.deepEqual(sent, [`/v1/deploymentPipelines/${id(301)}/stages/${id(500)}`]);
  });
}

test("the question and its answer both outlive a restart", async (t) => {
  const { api, open, run } = await reopened(t, "returned-restart-", { sources: [source(1), source(2)] });
  await open();
  const asked = await run({ goal: update, answers: { ...reading("g1"), ...taking("g2", "g1") } });
  await open();
  const again = await run({ run_id: asked.run_id, status: true });
  assert.deepEqual(candidateRows(again, "g1/list").map((row) => row.token), candidateRows(asked, "g1/list").map((row) => row.token));
  const pending = await run({ run_id: asked.run_id, answers: { "g1/list": { token: candidateRows(again, "g1/list")[1].token } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  await open();
  const kept = await run({ run_id: asked.run_id, status: true });
  assert.equal(kept.status, "needs_confirmation", JSON.stringify(kept.error));
  assert.equal((await run({ run_id: asked.run_id, confirm: kept.confirmation.digest })).status, "completed");
  assert.deepEqual(api.sent().map((call) => call.path), [updated(2)]);
});

test("a read that returns nothing leaves the run waiting: continue repeats that read only, and no write is sent twice", async (t) => {
  const { api, run, approve } = await started(t, { sources: [] });
  const goal = { operations: ["fabric/107", "power-bi/211", "power-bi/127"] };
  const waiting = await approve(await run({ goal, answers: { "g1/body:displayName": value("First"), ...reading("g2"), ...taking("g3", "g2") } }));
  assert.deepEqual([waiting.status, waiting.error.code], ["paused", "returned_nothing"]);
  for (const says of [/g2 \(power-bi\/211\) returned 0 records/u, /g3\/path_parameters:gatewayId, g3\/path_parameters:datasourceId/u, /continue reads g2 again/u, /or answers gives these inputs/u]) assert.match(waiting.error.message, says);
  const still = await run({ run_id: waiting.run_id, continue: true });
  assert.deepEqual([still.status, still.error.code, api.reads("/datasources")], ["paused", "returned_nothing", 2]);
  api.state.sources = [source(1)];
  const done = await approve(await run({ run_id: waiting.run_id, continue: true }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.path), ["/v1/workspaces", updated(1)]);
  assert.equal(api.reads("/datasources"), 3);
});

test("records without the value are told apart from no records at all", async (t) => {
  const { run } = await started(t, { sources: [{ name: "Bare", datasourceType: "Web" }] });
  const waiting = await run({ goal: update, answers: { ...reading("g1"), ...taking("g2", "g1") } });
  assert.match(waiting.error.message, /no record that holds every value needed \(records read: 1\)/u);
});

test("a condition that no record meets can be changed in the same run, also after a write, and the values in the list are named", async (t) => {
  const { api, run, approve } = await started(t, { sources: [source(1), source(2)] });
  const goal = { operations: ["fabric/107", "power-bi/211", "power-bi/127"] };
  const waiting = await approve(await run({ goal, answers: { "g1/body:displayName": value("First"), ...reading("g2"), ...taking("g3", "g2"), "g2/list": { set: { where: { name: "Nope" } } } } }));
  for (const says of [/no record that meets the stated conditions \(records read: 2\)/u, /answers can also give g2\/list another condition/u, /Values of name in the list: Source 1, Source 2/u]) assert.match(waiting.error.message, says);
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g2/list": { set: { where: { name: "Source 2" } } } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.path), ["/v1/workspaces", updated(2)]);
  assert.equal(api.reads("/datasources"), 1);
});

test("every one of many records can be listed and chosen by name", async (t) => {
  const { api, run, approve } = await started(t, { sources: Array.from({ length: 25 }, (_, index) => source(index + 1)) });
  const open = await run({ goal: update, answers: { ...reading("g1"), ...taking("g2", "g1") } });
  assert.equal((await run({ run_id: open.run_id, read: { choices: true } })).candidates.length, 25);
  assert.equal((await approve(await run({ run_id: open.run_id, answers: { "g1/list": { match: { name: "Source 25" } } } }))).status, "completed");
  assert.deepEqual(api.sent().map((call) => call.path), [updated(25)]);
});

test("values that were not returned can be given one by one, and the run goes on from where it was", async (t) => {
  const { api, run, approve } = await started(t, { items: [], sources: [] });
  const goal = { operations: ["fabric/107", "fabric/343", "fabric/304"] };
  const answers = { "g1/body:displayName": value("First"), "g2/path_parameters:workspaceId": homeWorkspace, "g3/path_parameters:workspaceId": homeWorkspace, "g3/body:displayName": from("g2", "value[].displayName"), "g3/body:parentFolderId": from("g2", "value[].folderId") };
  const waiting = await approve(await run({ goal, answers }));
  assert.deepEqual([waiting.status, waiting.error?.code], ["paused", "returned_nothing"], JSON.stringify(waiting));
  await assert.rejects(run({ run_id: waiting.run_id, answers: { "g1/body:displayName": value("Other") } }), { code: "run_answers_refused" });
  const partly = await run({ run_id: waiting.run_id, answers: { "g3/body:displayName": value("Notes") } });
  assert.deepEqual([partly.status, partly.error?.code], ["paused", "returned_nothing"]);
  assert.doesNotMatch(partly.error.message, /displayName/u);
  api.state.items = [{ ...report(7), folderId: id(50) }];
  const done = await approve(await run({ run_id: waiting.run_id, continue: true }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.path), ["/v1/workspaces", `/v1/workspaces/${id(1)}/folders`]);
  assert.deepEqual(api.sent()[1].body, { displayName: "Notes", parentFolderId: id(50) });
});

test("every value that was not returned can be given in one call after a write", async (t) => {
  const { api, run, approve } = await started(t);
  const goal = { operations: ["fabric/107", "fabric/343", "fabric/304"] };
  const waiting = await approve(await run({ goal, answers: { "g1/body:displayName": value("First"), "g2/path_parameters:workspaceId": homeWorkspace, "g3/path_parameters:workspaceId": homeWorkspace, "g3/body:displayName": from("g2", "value[].displayName"), "g3/body:parentFolderId": from("g2", "value[].folderId") } }));
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g3/body:displayName": value("Notes"), "g3/body:parentFolderId": { match: { displayName: "Archive" } } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => [call.path, call.body.displayName, call.body.parentFolderId]), [["/v1/workspaces", "First", undefined], [`/v1/workspaces/${id(1)}/folders`, "Notes", id(50)]]);
});

test("a list returned by a write is asked about in the same way and the write is not repeated", async (t) => {
  const tags = [{ id: id(61), displayName: "A", scope: { type: "Tenant" } }, { id: id(62), displayName: "B", scope: { type: "Tenant" } }];
  const { api, run, approve } = await started(t, { tags });
  const goal = { operations: ["fabric/95", "fabric/97"] };
  const open = await approve(await run({ goal, answers: { "g1/body:createTagsRequest": value([{ displayName: "A" }, { displayName: "B" }]), "g2/path_parameters:tagId": from("g1", "tags[].id"), "g2/body:displayName": value("Z") } }));
  assert.equal(open.status, "needs_answer", JSON.stringify(open.error));
  const [question] = runQuestions(open);
  const done = await approve(await run({ run_id: open.run_id, answers: { [question.ref]: { token: candidateRows(open, question.ref)[1].token } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.path), ["/v1/admin/tags/bulkCreateTags", `/v1/admin/tags/${id(62)}`]);
});

test("one value given to an input that takes a list is sent as a list of one, and a list of values as it is", async (t) => {
  const single = await started(t);
  const goal = { operations: ["fabric/107", "fabric/347"] };
  const done = await single.approve(await single.run({ goal, answers: { "g1/body:displayName": value("Home 2"), "g2/path_parameters:workspaceId": homeWorkspace, "g2/body:items": from("g1", "id") } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  const [created, moved] = single.api.sent();
  assert.equal(created.path, "/v1/workspaces");
  assert.deepEqual(moved.body.items, [done.goal_results.g1.records[0].id]);
  const several = await started(t, { items: [report(7), report(8)] });
  await several.approve(await several.run({ goal: { operations: ["fabric/343", "fabric/347"] }, answers: { "g1/path_parameters:workspaceId": homeWorkspace, "g2/path_parameters:workspaceId": homeWorkspace, "g2/body:items": from("g1", "value[].id") } }));
  assert.deepEqual(several.api.sent()[0].body.items, [id(7), id(8)]);
});

test("a text in a file takes one record's value, and asks when there are several", async (t) => {
  const goal = { operations: ["fabric/343", "fabric/646"] };
  const answers = { "g1/path_parameters:workspaceId": homeWorkspace, ...await filled(t, { step: "g1", member: "value[].displayName" }) };
  const text = (call) => Buffer.from(call.body.definition.parts[0].payload, "base64").toString();
  const one = await started(t, { items: [report(7)] });
  assert.equal((await one.approve(await one.run({ goal, answers }))).status, "completed");
  assert.equal(text(one.api.sent()[0]), "{\"server\":\"Report 7\"}");
  const two = await started(t, { items: [report(7), report(8)] });
  const open = await two.run({ goal, answers });
  assert.equal(open.status, "needs_answer", JSON.stringify(open.error));
  await two.approve(await two.run({ run_id: open.run_id, answers: { "g1/list": { token: candidateRows(open, "g1/list")[1].token } } }));
  assert.equal(text(two.api.sent()[0]), "{\"server\":\"Report 8\"}");
});

test("a question about returned records stays answerable however long it is open, and its answer holds until the approval", async (t) => {
  const systemNow = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => systemNow() + later);
  const { api, run, approve } = await started(t, { sources: [source(1), source(2)] });
  const goal = { operations: ["fabric/107", "power-bi/211", "power-bi/127"] };
  const open = await approve(await run({ goal, answers: { "g1/body:displayName": value("First"), ...reading("g2"), ...taking("g3", "g2") } }));
  later += 2 * hour;
  const pending = await run({ run_id: open.run_id, answers: { "g2/list": { token: candidateRows(open, "g2/list")[1].token } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  later += 2 * hour;
  const done = await approve(await run({ run_id: open.run_id, status: true }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.path), ["/v1/workspaces", updated(2)]);
});

const folderFrom = { operations: ["fabric/343", "fabric/107", "fabric/343", "fabric/304"] };
const folderAnswers = {
  "g1/path_parameters:workspaceId": homeWorkspace, "g2/body:displayName": value("First"), "g3/path_parameters:workspaceId": homeWorkspace, "g4/path_parameters:workspaceId": homeWorkspace,
  "g4/body:displayName": value("Notes"), "g4/body:parentFolderId": from("g3", "value[].folderId"),
};

for (const producer of ["g1", "g3"]) {
  test(`a value that was not returned can be taken from another field that ${producer} returned, without repeating a write`, async (t) => {
    const { api, run, approve } = await started(t, { items: [report(7)] });
    const waiting = await approve(await run({ goal: folderFrom, answers: folderAnswers }));
    assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
    const done = await approve(await run({ run_id: waiting.run_id, answers: { "g4/body:parentFolderId": from(producer, "value[].id") } }));
    assert.equal(done.status, "completed", JSON.stringify(done.error));
    assert.deepEqual(api.sent().map((call) => [call.path, call.body.parentFolderId]), [["/v1/workspaces", undefined], [`/v1/workspaces/${id(1)}/folders`, id(7)]]);
  });
}

const oneFolder = { operations: ["fabric/107", "fabric/343", "fabric/304"] };
const oneFolderAnswers = {
  "g1/body:displayName": value("First"), "g2/path_parameters:workspaceId": homeWorkspace, "g3/path_parameters:workspaceId": homeWorkspace, "g3/body:displayName": value("Notes"), "g3/body:parentFolderId": from("g2", "value[].folderId"),
};

test("an answer that would repeat the plan for each record is refused after a write, and the run still takes one value", async (t) => {
  const { api, run, approve } = await started(t, { items: [report(7)] });
  const waiting = await approve(await run({ goal: oneFolder, answers: oneFolderAnswers }));
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  await assert.rejects(run({ run_id: waiting.run_id, answers: { "g3/body:parentFolderId": { set: "all" } } }), { code: "run_answers_refused" });
  assert.equal((await run({ run_id: waiting.run_id, status: true })).status, "paused");
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g3/body:parentFolderId": { match: { displayName: "Archive" } } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => [call.path, call.body.parentFolderId]), [["/v1/workspaces", undefined], [`/v1/workspaces/${id(1)}/folders`, id(50)]]);
});

test("before any write, an answer may repeat the plan for each record", async (t) => {
  const { api, run, approve } = await started(t, { items: [report(7)], folders: [folder(50, "Archive"), folder(51, "Drafts")] });
  const { "g1/body:displayName": _first, ...rest } = oneFolderAnswers;
  const moved = Object.fromEntries(Object.entries(rest).map(([ref, answer]) => [ref.replace(/^g(\d)/u, (_, step) => `g${step - 1}`), answer]));
  const waiting = await run({ goal: { operations: ["fabric/343", "fabric/304"] }, answers: { ...moved, "g2/body:parentFolderId": from("g1", "value[].folderId") } });
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g2/body:parentFolderId": { set: "all" } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.body.parentFolderId), [id(50), id(51)]);
});

test("a write that copies an input given later is confirmed again with it, and both are sent once", async (t) => {
  const { api, run, approve } = await started(t, { items: [report(7)] });
  const goal = { operations: [...oneFolder.operations, "fabric/304"] };
  const waiting = await approve(await run({ goal, answers: { ...oneFolderAnswers, "g4/path_parameters:workspaceId": homeWorkspace, "g4/body:displayName": value("More"), "g4/body:parentFolderId": { same_as: "g3/body:parentFolderId" } } }));
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g3/body:parentFolderId": { id: id(50) } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => [call.body.displayName, call.body.parentFolderId]), [["First", undefined], ["Notes", id(50)], ["More", id(50)]]);
});

test("a text in a file that was not returned is answered under the ref the message names, also after a write", async (t) => {
  const { api, run, approve } = await started(t, { items: [] });
  const { "g2/path_parameters:workspaceId": workspace, "g2/body:displayName": name, "g2/body:definition.parts": parts } = await filled(t, { step: "g2", member: "value[].displayName" });
  const waiting = await approve(await run({ goal: { operations: ["fabric/107", "fabric/343", "fabric/646"] }, answers: { "g1/body:displayName": value("First"), "g2/path_parameters:workspaceId": homeWorkspace, "g3/path_parameters:workspaceId": workspace, "g3/body:displayName": name, "g3/body:definition.parts": parts } }));
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  assert.match(waiting.error.message, /no value yet: g3\/body:definition\.parts\./u);
  const [{ path, payload: { file } }] = parts.each;
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g3/body:definition.parts": { each: [{ path, payload: { file: file.path } }] } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.path), ["/v1/workspaces", `/v1/workspaces/${id(1)}/variableLibraries`]);
});

test("a run whose process ends after an answer named another completed read goes on after the restart", async (t) => {
  const { api, open, run, approve } = await reopened(t, "returned-answer-", { items: [report(7)] });
  await open();
  const waiting = await approve(await run({ goal: folderFrom, answers: folderAnswers }));
  await open();
  const answered = await run({ run_id: waiting.run_id, answers: { "g4/body:parentFolderId": from("g1", "value[].id") } });
  assert.equal(answered.status, "needs_confirmation", JSON.stringify(answered.error));
  await open();
  const done = await approve(await run({ run_id: waiting.run_id, status: true }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.body.parentFolderId), [undefined, id(7)]);
});

const workspace = (number, displayName) => ({ id: id(number), displayName, type: "Workspace", description: "" });

test("a value that a write sent once did not return is given for the writes of every record", async (t) => {
  const { api, run, approve } = await started(t, { workspaces: [workspace(1, "Home"), workspace(2, "Second")] });
  const waiting = await approve(await run({ goal: { operations: ["fabric/107", "fabric/304"] }, answers: { "g1/body:displayName": value("First"), "g2/path_parameters:workspaceId": { set: "all" }, "g2/body:displayName": from("g1", "capacityId") } }));
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g2/body:displayName": value("Notes") } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => [call.path, call.body.displayName]), [["/v1/workspaces", "First"], [`/v1/workspaces/${id(1)}/folders`, "Notes"], [`/v1/workspaces/${id(2)}/folders`, "Notes"]]);
});

test("a value that the write of a record did not return is given as the message says, and no write is repeated", async (t) => {
  const { api, run, approve } = await started(t, { workspaces: [workspace(1, "Home"), workspace(2, "Second")] });
  const waiting = await approve(await run({ goal: { operations: ["fabric/304", "fabric/304"] }, answers: { "g1/path_parameters:workspaceId": { set: "all" }, "g1/body:displayName": value("Outer"), "g2/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" }, "g2/body:displayName": from("g1", "parentFolderId") } }));
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  assert.match(waiting.error.message, /used for every record still to do/u);
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g2/body:displayName": value("Inner") } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => `${call.path} ${call.body.displayName}`).sort(), [1, 2].flatMap((number) => ["Inner", "Outer"].map((name) => `/v1/workspaces/${id(number)}/folders ${name}`)));
});

test("a record already chosen is not asked about again when more or fewer inputs take from its list", async (t) => {
  const more = await started(t, { sources: [source(1), source(2)], items: [report(7)] });
  const goal = { operations: ["power-bi/211", "power-bi/127", "fabric/343", "fabric/304"] };
  const open = await more.run({ goal, answers: { ...reading("g1"), ...taking("g2", "g1"), "g3/path_parameters:workspaceId": homeWorkspace, "g4/path_parameters:workspaceId": homeWorkspace, "g4/body:displayName": from("g3", "value[].folderId") } });
  const waiting = await more.approve(await more.run({ run_id: open.run_id, answers: { "g1/list": { token: candidateRows(open, "g1/list")[1].token } } }));
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  const done = await more.approve(await more.run({ run_id: open.run_id, answers: { "g4/body:displayName": from("g1", "value[].name") } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error ?? done.questions));
  assert.deepEqual([more.api.sent().length, more.api.sent().at(-1).body.displayName], [2, "Source 2"]);
  const fewer = await started(t, { sources: [source(1), source(2)] });
  const asked = await fewer.run({ goal: update, answers: { ...reading("g1"), ...taking("g2", "g1") } });
  const chosen = await fewer.run({ run_id: asked.run_id, answers: { "g1/list": { token: candidateRows(asked, "g1/list")[1].token } } });
  const changed = await fewer.run({ run_id: chosen.run_id, answers: { "g2/path_parameters:datasourceId": value(id(202)) } });
  assert.notEqual(runQuestions(changed)[0]?.ref, "g1/list", JSON.stringify(changed.questions));
});

const takingItem = (member, folderId) => ({
  goal: { operations: ["fabric/343", "fabric/304"] },
  answers: { "g1/path_parameters:workspaceId": homeWorkspace, "g2/path_parameters:workspaceId": homeWorkspace, "g2/body:displayName": from("g1", member), "g2/body:parentFolderId": folderId },
});

test("a value the chosen record lacks is asked for, and never taken from another record", async (t) => {
  const { api, run, approve } = await started(t, { items: [report(7, "Bare"), { ...report(8, "Filed"), folderId: id(51) }], folders: [folder(50, "Archive"), folder(51, "Drafts")] });
  const open = await run(takingItem("value[].displayName", { id: id(50) }));
  const chosen = await run({ run_id: open.run_id, answers: { "g1/list": { match: { displayName: "Bare" } } } });
  assert.equal(chosen.status, "needs_confirmation", JSON.stringify(chosen.error));
  const waiting = await run({ run_id: open.run_id, answers: { "g2/body:parentFolderId": from("g1", "value[].folderId") } });
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  assert.match(waiting.error.message, /in the record chosen from its list/u);
  const done = await approve(await run({ run_id: open.run_id, answers: { "g2/body:parentFolderId": { id: id(50) } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.body), [{ displayName: "Bare", parentFolderId: id(50) }]);
});

test("a record already chosen is not asked about again when an answer makes the plan repeat for each record", async (t) => {
  const { api, run, approve } = await started(t, { items: [report(7, "Bare"), report(8, "Filed")], folders: [folder(50, "Archive"), folder(51, "Drafts")] });
  const open = await run(takingItem("value[].displayName", { id: id(50) }));
  await run({ run_id: open.run_id, answers: { "g1/list": { match: { displayName: "Bare" } } } });
  const done = await approve(await run({ run_id: open.run_id, answers: { "g2/body:parentFolderId": { set: "all" } } }));
  assert.equal(done.status, "completed", JSON.stringify(done.questions));
  assert.deepEqual(api.sent().map((call) => call.body), [{ displayName: "Bare", parentFolderId: id(50) }, { displayName: "Bare", parentFolderId: id(51) }]);
});

test("when the chosen record is gone, the only one left is asked about, not used by itself", async (t) => {
  const { api, open, run } = await reopened(t, "returned-gone-", { items: [report(7, "Bare"), report(8, "Filed")] });
  await open();
  const asked = await run(takingItem("value[].displayName", { id: id(50) }));
  assert.equal((await run({ run_id: asked.run_id, answers: { "g1/list": { match: { displayName: "Bare" } } } })).status, "needs_confirmation");
  api.state.items = [report(8, "Filed")];
  await open();
  const again = await run({ run_id: asked.run_id, status: true });
  assert.equal(again.status, "needs_answer", JSON.stringify(again));
  assert.deepEqual(candidateRows(again, "g1/list").map((row) => row.name), ["Filed"]);
  assert.match(runQuestions(again)[0].ask, /no longer returns the record chosen before/u);
  assert.deepEqual(api.sent(), []);
});

const tagged = (...tags) => ({ ...report(7), tags });
const takingTag = { goal: { operations: ["fabric/343", "fabric/97"] }, answers: { "g1/path_parameters:workspaceId": homeWorkspace, "g2/path_parameters:tagId": from("g1", "value[].tags[].id"), "g2/body:displayName": value("Z") } };

test("a value the chosen entry of a list inside a record lacks is asked for, and never taken from the entry beside it", async (t) => {
  const { api, run, approve } = await started(t, { items: [tagged({ id: id(61) }, { id: id(62), displayName: "Beside" })] });
  const open = await run(takingTag);
  const token = candidateRows(open, "g1/list").find((row) => JSON.stringify(row).includes(id(61))).token;
  assert.equal((await run({ run_id: open.run_id, answers: { "g1/list": { token } } })).status, "needs_confirmation");
  const waiting = await run({ run_id: open.run_id, answers: { "g2/body:displayName": from("g1", "value[].tags[].displayName") } });
  assert.match(waiting.error?.message ?? "", /no value yet: g2\/body:displayName\./u, JSON.stringify(waiting));
  const done = await approve(await run({ run_id: open.run_id, answers: { "g2/body:displayName": value("Given") } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => [call.path, call.body.displayName]), [[`/v1/admin/tags/${id(61)}`, "Given"]]);
});

test("a chosen entry stays chosen when only another field of its record has changed", async (t) => {
  const { api, open, run, approve } = await reopened(t, "returned-entry-", { items: [tagged({ id: id(61) }, { id: id(62) })] });
  await open();
  const asked = await run({ ...takingTag, answers: { ...takingTag.answers, "g2/body:displayName": from("g1", "value[].displayName") } });
  const token = candidateRows(asked, "g1/list").find((row) => JSON.stringify(row).includes(id(62))).token;
  await run({ run_id: asked.run_id, answers: { "g1/list": { token } } });
  api.state.items = [{ ...tagged({ id: id(61) }, { id: id(62) }), displayName: "Renamed" }];
  await open();
  const done = await approve(await run({ run_id: asked.run_id, status: true }));
  assert.equal(done.status, "completed", JSON.stringify(done.questions));
  assert.deepEqual(api.sent().map((call) => [call.path, call.body.displayName]), [[`/v1/admin/tags/${id(62)}`, "Renamed"]]);
});

test("after a write that used the chosen record, only the value it lacks is waited for", async (t) => {
  const { api, run, approve } = await started(t, { items: [report(7, "First"), { ...report(8, "Second"), folderId: id(51) }], sources: [] });
  const goal = { operations: ["fabric/343", "fabric/304", "power-bi/211", "fabric/304"] };
  const open = await run({ goal, answers: { ...takingItem("value[].displayName", { id: id(50) }).answers, ...reading("g3"), "g4/path_parameters:workspaceId": homeWorkspace, "g4/body:displayName": from("g3", "value[].name") } });
  const waiting = await approve(await run({ run_id: open.run_id, answers: { "g1/list": { match: { displayName: "First" } } } }));
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  const lacking = await run({ run_id: open.run_id, answers: { "g4/body:displayName": from("g1", "value[].folderId") } });
  assert.match(lacking.error?.message ?? "", /no value yet: g4\/body:displayName\./u, JSON.stringify(lacking));
  const done = await approve(await run({ run_id: open.run_id, answers: { "g4/body:displayName": value("Given") } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(api.sent().map((call) => call.body.displayName), ["First", "Given"]);
});

test("a chosen record stays chosen when another record has the same value for what is taken instead", async (t) => {
  const { api, run, approve } = await started(t, { items: [report(7, "Same"), report(8, "Same"), report(9, "Other")] });
  const open = await run(takingItem("value[].id", { id: id(50) }));
  await run({ run_id: open.run_id, answers: { "g1/list": { id: id(8) } } });
  const done = await approve(await run({ run_id: open.run_id, answers: { "g2/body:displayName": from("g1", "value[].displayName") } }));
  assert.equal(done.status, "completed", JSON.stringify(done.questions));
  assert.deepEqual(api.sent().map((call) => call.body.displayName), ["Same"]);
});

test("a value taken later from one completed record is taken from what was read, without reading it again", async (t) => {
  const { api, run, approve } = await started(t, { items: [report(7)] });
  const goal = { operations: ["fabric/113", ...folderFrom.operations.slice(1)] };
  const waiting = await approve(await run({ goal, answers: { ...folderAnswers, "g4/body:displayName": from("g3", "value[].folderId"), "g4/body:parentFolderId": { id: id(50) } } }));
  assert.equal(waiting.error?.code, "returned_nothing", JSON.stringify(waiting));
  const reads = api.reads(`/workspaces/${id(1)}`);
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g4/body:displayName": from("g1", "displayName") } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual([api.reads(`/workspaces/${id(1)}`), api.sent().length, api.sent()[1].body.displayName], [reads, 2, "Home"]);
});

test("a value that was not returned can be taken from what a completed write returned", async (t) => {
  const { api, run, approve } = await started(t, { items: [report(7)] });
  const waiting = await approve(await run({ goal: folderFrom, answers: folderAnswers }));
  const done = await approve(await run({ run_id: waiting.run_id, answers: { "g4/body:parentFolderId": from("g2", "id") } }));
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.equal(api.sent().length, 2);
  assert.match(api.sent()[1].body.parentFolderId, /^00000000-/u);
});

test("continue does not repeat a read whose inputs were given since", async (t) => {
  const { api, run, approve } = await started(t, { items: [], sources: [] });
  const goal = { operations: ["fabric/343", "fabric/304", "power-bi/211", "power-bi/127"] };
  const waiting = await run({ goal, answers: { "g1/path_parameters:workspaceId": homeWorkspace, "g2/path_parameters:workspaceId": homeWorkspace, "g2/body:displayName": from("g1", "value[].displayName"), ...reading("g3"), ...taking("g4", "g3") } });
  const later = await approve(await run({ run_id: waiting.run_id, answers: { "g2/body:displayName": value("Notes") } }));
  assert.match(later.error?.message ?? "", /g3 \(power-bi\/211\)/u, JSON.stringify(later));
  const before = api.reads("/items");
  api.state.sources = [source(1)];
  assert.equal((await approve(await run({ run_id: waiting.run_id, continue: true }))).status, "completed");
  assert.equal(api.reads("/items"), before);
  assert.equal(api.sent().length, 2);
});

test("records without the field a list input takes are counted, not reported as no records", async (t) => {
  const { run } = await started(t, { items: [report(7), report(8)] });
  const waiting = await run({ goal: { operations: ["fabric/343", "fabric/347"] }, answers: { "g1/path_parameters:workspaceId": homeWorkspace, "g2/path_parameters:workspaceId": homeWorkspace, "g2/body:items": from("g1", "value[].folderId") } });
  assert.match(waiting.error.message, /no record that holds every value needed \(records read: 2\)/u);
});

test("an answer to a question about returned records that comes with another answer is refused, and the question stays open", async (t) => {
  const { run } = await started(t, { sources: [source(1), source(2)] });
  const open = await run({ goal: update, answers: { ...reading("g1"), ...taking("g2", "g1") } });
  await assert.rejects(run({ run_id: open.run_id, answers: { "g1/list": { token: candidateRows(open, "g1/list")[0].token }, "g2/body:credentialDetails.privacyLevel": value("Private") } }), { code: "run_answers_refused" });
  assert.equal((await run({ run_id: open.run_id, status: true })).status, "needs_answer");
});

test("a list inside each element of a list is refused in the plan, with what to use instead", async (t) => {
  const { runtime, api } = await started(t);
  const goal = { operations: ["fabric/106", "power-bi/10"] };
  await assert.rejects(operationHandlers.operation_plan(runtime, { goal, answers: { "g2/body:capacityMigrationAssignments[].workspacesToAssign": from("g1", "value[].id") } }, signal), (error) => /operation_call/u.test(error.message));
  assert.deepEqual(api.calls, []);
});
