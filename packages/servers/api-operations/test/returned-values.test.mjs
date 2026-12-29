import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun, writeRows } from "./support/runs.mjs";
import { rowsOf } from "./support/plan-groups.mjs";
import { treePaths } from "./support/field-tree.mjs";
import { refusalFacts } from "./support/refusals.mjs";

const fixture = (name) => fileURLToPath(new URL(`./fixtures/returned/${name}`, import.meta.url));
const made = (number) => `00000000-0000-4000-8000-00000000000${number}`;
const value = (stated) => ({ value: stated });
const returned = (step, member = "id") => ({ step, member });
const part = (path, file) => ({ path, payload: { file }, payloadType: "InlineBase64" });

async function setup(t, beforeAnswer = () => undefined) {
  const sent = [];
  const runtime = await corpusRuntime(t, async (url, init = {}) => {
    if ((init.method ?? "GET") === "GET") return json({ value: [] });
    const body = JSON.parse(await new Response(init.body).text());
    sent.push({ path: new URL(String(url)).pathname, body });
    try { await beforeAnswer(); }
    catch (error) { return error.answer; }
    const { definition: _definition, ...record } = body;
    return json({ description: "", ...record, id: made(sent.length), type: "Workspace" }, 201);
  });
  return { sent, runtime, run: (request) => settledRun(runtime, request, signal) };
}

async function confirmed(run, request) {
  const stops = [];
  let reply = await run(request);
  while (reply.status === "needs_confirmation") {
    stops.push(reply);
    reply = await run({ run_id: reply.run_id, confirm: reply.confirmation.digest });
  }
  return { stops, done: reply };
}

const outcomesOf = (view) => Object.fromEntries(rowsOf(view.steps).map((row) => [row.step, row.outcome]));
const byRef = (left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right));
const decoded = (entry) => Buffer.from(entry.payload, "base64").toString();

test("one run creates items that need each other's IDs in inputs of several kinds and inside files, under one confirmation that names where each value comes from", async (t) => {
  const { sent, run } = await setup(t);
  const { stops, done } = await confirmed(run, {
    goal: { operations: ["fabric/107", "fabric/304", "fabric/509", "fabric/646"] },
    answers: {
      "g1/body:displayName": value("Home"), "g2/body:displayName": value("Notes"), "g3/body:displayName": value("Reader"), "g3/body:definition.format": value("ipynb"), "g4/body:displayName": value("Settings"),
      "g3/body:folderId": { returned: returned("g2") }, "g3/body:description": { returned: returned("g2", "displayName") },
      "g3/body:definition.parts": { each: [part("notebook-content.ipynb", { path: fixture("notebook-content.ipynb"), fill: { "<WORKSPACE>": returned("g1"), "<FOLDER>": returned("g2") } })] },
      "g4/body:definition.parts": { each: [part("variables.json", { path: fixture("variables.json"), fill: { "<WORKSPACE>": returned("g1") } })] },
    },
  });
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(stops.length, 1);
  assert.deepEqual(writeRows(stops.at(-1)).map((row) => row.operation), ["fabric/107", "fabric/304", "fabric/509", "fabric/646"]);
  const shown = writeRows(stops[0]);
  assert.deepEqual(shown.map((row) => new URL(row.url).pathname), ["/v1/workspaces", "/v1/workspaces/{g1.id}/folders", "/v1/workspaces/{g1.id}/notebooks", "/v1/workspaces/{g1.id}/variableLibraries"].map((path) => encodeURI(path)));
  assert.deepEqual([shown[2].body.folderId, shown[2].body.description], ["{g2.id}", "{g2.displayName}"]);
  assert.deepEqual(rowsOf(stops.at(-1).confirmation.filled_by_earlier_steps).filter((row) => row.ref.includes("body:")).map((row) => [row.ref, row.text, row.value, row.returned_by]).sort(byRef), [
    ["g3/body:description", null, "{g2.displayName}", "g2"], ["g3/body:folderId", null, "{g2.id}", "g2"],
    ["g3/body:definition.parts[].payload", "<WORKSPACE>", "{g1.id}", "g1"], ["g3/body:definition.parts[].payload", "<FOLDER>", "{g2.id}", "g2"],
    ["g4/body:definition.parts[].payload", "<WORKSPACE>", "{g1.id}", "g1"],
  ].sort(byRef));
  const { confirmation } = stops[0];
  assert.deepEqual(rowsOf(confirmation.earlier_steps), [
    { step: "g1", operation: "fabric/107", name: "Workspaces_CreateWorkspace", given: [{ ref: "g1/body:displayName", value: "Home" }] },
    { step: "g2", operation: "fabric/304", name: "Folders_CreateFolder", given: [{ ref: "g2/body:displayName", value: "Notes" }] },
  ]);
  assert.deepEqual([...new Set(rowsOf(confirmation.filled_by_earlier_steps).map((row) => row.returned_by))].sort(), rowsOf(confirmation.earlier_steps).map((row) => row.step));
  assert.equal(confirmation.files, undefined);
  const payloads = shown.flatMap((row) => row.body.definition?.parts ?? []).map((entry) => entry.payload);
  assert.deepEqual(payloads.map((payload) => payload.file), [fixture("notebook-content.ipynb"), fixture("variables.json")]);
  for (const payload of payloads) assert.deepEqual([payload.file_bytes, payload.file_sha256], [(await readFile(payload.file)).length, createHash("sha256").update(await readFile(payload.file)).digest("hex")]);
  assert.deepEqual(outcomesOf(done), { g1: "completed", g2: "completed", g3: "completed", g4: "completed" });
  assert.equal(done.outcome.outcomes, undefined);
  assert.deepEqual(done.outcome.returned.filter((entry) => entry.step === "g1"), [
    { step: "g1", for: ["g2/path_parameters:workspaceId", "g3/path_parameters:workspaceId", "g4/path_parameters:workspaceId"], value: made(1) },
    { step: "g1", for: ["g3/body:definition.parts[].payload", "g4/body:definition.parts[].payload"], text: "<WORKSPACE>", value: made(1) },
  ]);
  const [, , notebook, library] = sent;
  assert.equal(library.body.folderId, undefined);
  assert.deepEqual([notebook.body.folderId, notebook.body.description], [made(2), "Notes"]);
  const filled = async (name, fill) => Object.entries(fill).reduce((text, [mark, id]) => text.replaceAll(mark, id), await readFile(fixture(name), "utf8"));
  assert.equal(decoded(notebook.body.definition.parts[0]), await filled("notebook-content.ipynb", { "<WORKSPACE>": made(1), "<FOLDER>": made(2) }));
  assert.equal(decoded(library.body.definition.parts[0]), await filled("variables.json", { "<WORKSPACE>": made(1) }));
});

async function readBack(t, answerRead) {
  const folder = await mkdtemp(join(tmpdir(), "sealed-read-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "variables.json");
  await writeFile(path, "{\"server\":\"<SERVER>\"}");
  const calls = [];
  const runtime = await corpusRuntime(t, async (url, init = {}) => {
    const { pathname } = new URL(String(url));
    const method = init.method ?? "GET";
    if (method === "GET") {
      if (pathname.split("/").length === 4 && pathname.endsWith("/workspaces")) return json({ value: [] });
      calls.push([method, pathname]);
      return answerRead(pathname);
    }
    const body = JSON.parse(await new Response(init.body).text());
    calls.push([method, pathname, body]);
    const { definition: _definition, ...record } = body;
    return json({ description: "", ...record, id: made(calls.length), type: "Warehouse", workspaceId: made(1) }, 201);
  });
  return { calls, path, run: (request) => settledRun(runtime, request, signal) };
}

const warehouseGoal = { operations: ["fabric/107", "fabric/658", "fabric/665", "fabric/646"] };
const warehouseAnswers = (path) => ({
  "g1/body:displayName": value("Home"), "g2/body:displayName": value("Store"), "g3/path_parameters:warehouseId": { returned: returned("g2") }, "g4/body:displayName": value("Settings"),
  "g4/body:definition.parts": { each: [part("variables.json", { path, fill: { "<SERVER>": returned("g3", "properties.connectionString") } })] },
});

test("a value read back from what the run creates is covered by the one confirmation, which names the read and what it reads", async (t) => {
  const { calls, path, run } = await readBack(t, () => json({ id: made(2), displayName: "Store", description: "", type: "Warehouse", workspaceId: made(1), properties: { connectionString: "store.example", createdDate: "2026-01-01T00:00:00Z", lastUpdatedTime: "2026-01-01T00:00:00Z" } }));
  const pending = await run({ goal: warehouseGoal, answers: warehouseAnswers(path) });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.deepEqual(writeRows(pending).map((row) => row.operation), ["fabric/107", "fabric/658", "fabric/646"]);
  const filled = rowsOf(pending.confirmation.filled_by_earlier_steps).map((row) => [row.ref, row.value]);
  for (const expected of [["g3/path_parameters:workspaceId", "{g1.id}"], ["g3/path_parameters:warehouseId", "{g2.id}"], ["g4/body:definition.parts[].payload", "{g3.properties.connectionString}"]]) assert.ok(filled.some((row) => isDeepStrictEqual(row, expected)), JSON.stringify(filled));
  assert.deepEqual(calls, []);
  const done = await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(calls.map(([method]) => method), ["POST", "POST", "GET", "POST"]);
  assert.equal(decoded(calls.at(-1)[2].definition.parts[0]), "{\"server\":\"store.example\"}");
});

test("a read back that fails sends nothing that waits for it", async (t) => {
  const { calls, path, run } = await readBack(t, () => json({ errorCode: "InsufficientPrivileges", message: "Not allowed." }, 403));
  const { stops, done } = await confirmed(run, { goal: warehouseGoal, answers: warehouseAnswers(path) });
  assert.deepEqual([stops.length, done.status, outcomesOf(done)], [1, "failed", { g1: "completed", g2: "completed", g3: "failed", g4: "not_sent" }]);
  assert.deepEqual(calls.map(([method]) => method), ["POST", "POST", "GET"]);
});

const report = (number, displayName, type = "Report") => ({ id: made(number), displayName, description: "", type, workspaceId: made(1) });
const moveListed = { "g3/path_parameters:workspaceId": { returned: returned("g1") }, "g3/body:items": { returned: returned("g2", "value[].id") } };

test("a write that takes the records of a list read after an earlier write is confirmed on its own, with those records", async (t) => {
  const { calls, run } = await readBack(t, () => json({ value: [report(7, "First"), report(8, "Second")] }));
  const { stops, done } = await confirmed(run, { goal: { operations: ["fabric/107", "fabric/343", "fabric/347"] }, answers: { "g1/body:displayName": value("Home"), "g2/path_parameters:workspaceId": { returned: returned("g1") }, ...moveListed } });
  assert.deepEqual(stops.map((stop) => writeRows(stop).map((row) => row.operation)), [["fabric/107"], ["fabric/347"]], JSON.stringify(done.error));
  assert.deepEqual(writeRows(stops[1])[0].body.items, [made(7), made(8)]);
  assert.deepEqual(calls.map(([method]) => method), ["POST", "GET", "POST"]);
});

async function movedFrom(t, list, answers = {}) {
  const moved = [];
  const runtime = await corpusRuntime(t, async (url, init = {}) => {
    const address = new URL(String(url));
    if ((init.method ?? "GET") === "GET") return address.pathname.endsWith("/workspaces") ? json({ value: [{ id: made(1), displayName: "Home", description: "", type: "Workspace" }] }) : list(address);
    moved.push(JSON.parse(await new Response(init.body).text()).items);
    return json({ value: [] });
  });
  const home = { match: { displayName: "Home" } };
  const result = await confirmed((request) => settledRun(runtime, request, signal), { goal: { operations: ["fabric/343", "fabric/347"] }, answers: { "g1/path_parameters:workspaceId": home, "g2/path_parameters:workspaceId": home, "g2/body:items": { returned: returned("g1", "value[].id") }, ...answers } });
  return { ...result, moved };
}

test("a write takes every ID of a list the run has read, or of the records of it that meet the stated conditions", async (t) => {
  const list = () => json({ value: [report(7, "First"), report(8, "Second", "Notebook")] });
  const all = await movedFrom(t, list);
  assert.deepEqual([all.stops.length, writeRows(all.stops[0])[0].body.items, all.moved], [1, [made(7), made(8)], [[made(7), made(8)]]], JSON.stringify(all.done.error));
  const some = await movedFrom(t, list, { "g1/list": { set: { where: { type: "Notebook" } } } });
  assert.deepEqual([some.stops.length, some.moved], [1, [[made(8)]]], JSON.stringify(some.done.error));
});

test("a write takes nothing from a list that could not be read to its end", async (t) => {
  const { stops, done, moved } = await movedFrom(t, (address) => address.searchParams.has("continuationToken") ? json({ errorCode: "InsufficientPrivileges", message: "Not allowed." }, 403) : json({ value: [report(7, "First")], continuationToken: "next", continuationUri: `${address.href}?continuationToken=next` }));
  assert.deepEqual([stops, moved, done.status], [[], [], "stopped"], JSON.stringify(done));
  assert.match(done.error.message, /could not be read to its end/u);
});

test("a file that changes after the one approval is not sent, and what was already created is reported", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "sealed-file-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "variables.json");
  await writeFile(path, await readFile(fixture("variables.json"), "utf8"));
  const { sent, run } = await setup(t, () => writeFile(path, "{\"changed\":\"<WORKSPACE>\"}"));
  const pending = await run({
    goal: { operations: ["fabric/107", "fabric/646"] },
    answers: { "g1/body:displayName": value("Home"), "g2/body:displayName": value("Settings"), "g2/body:definition.parts": { each: [part("variables.json", { path, fill: { "<WORKSPACE>": returned("g1") } })] } },
  });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  assert.equal(writeRows(pending).length, 2);
  const stopped = await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual([stopped.status, stopped.error.code, outcomesOf(stopped)], ["stopped", "compose_refused", { g1: "completed", g2: "not_sent" }]);
  assert.deepEqual(sent.map((entry) => entry.path), ["/v1/workspaces"]);
});

test("a first write that fails sends nothing else that was approved with it", async (t) => {
  const { sent, run } = await setup(t, () => { throw Object.assign(new Error("refused"), { answer: json({ errorCode: "InsufficientPrivileges", message: "Not allowed." }, 403) }); });
  const { stops, done } = await confirmed(run, { goal: { operations: ["fabric/107", "fabric/304"] }, answers: { "g1/body:displayName": value("Home"), "g2/body:displayName": value("Notes") } });
  assert.deepEqual([stops.length, done.status, outcomesOf(done)], [1, "failed", { g1: "failed", g2: "not_sent" }]);
  assert.equal(sent.length, 1);
});

test("files sent into an item the same run creates are confirmed with it, each under the reference to its ID", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "sealed-upload-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const name of ["a.csv", "b.csv"]) await writeFile(join(folder, name), name);
  const sent = [];
  const runtime = await corpusRuntime(t, async (url, init = {}) => {
    const { pathname } = new URL(String(url));
    if ((init.method ?? "GET") === "GET") return json({ value: [{ id: made(9), displayName: "Home", type: "Workspace" }] });
    await new Response(init.body).arrayBuffer();
    sent.push(pathname);
    return json({ id: made(1), displayName: "Lake", type: "Lakehouse", workspaceId: made(9) }, 201);
  });
  const { stops, done } = await confirmed((request) => settledRun(runtime, request, signal), {
    goal: { operations: ["fabric/411", "onelake/15"] },
    answers: {
      "g1/path_parameters:workspaceId": { match: { displayName: "Home" } }, "g1/body:displayName": value("Lake"),
      "g2/path_parameters:workspaceGUID": { match: { displayName: "Home" } }, "g2/path_parameters:itemGUID": { returned: returned("g1") },
      "g2/body:$root": { set: { folder } }, "g2/path_parameters:itemRelativePath": { from_record: { set: "g2/body:$root", member: "path" } },
    },
  });
  assert.deepEqual([stops.length, done.status], [1, "completed"], JSON.stringify(done.error));
  const shown = writeRows(stops[0]).map((row) => decodeURIComponent(new URL(row.url).pathname));
  assert.equal(shown.length, 3);
  assert.ok(shown.slice(1).every((path) => path.startsWith(`/${made(9)}/{g1.id}/`)), JSON.stringify(shown));
  assert.deepEqual(sent, shown.map((path) => path.replace("{g1.id}", made(1))));
});

test("an optional input takes the ID an earlier operation of the same kind returns", async (t) => {
  const { sent, run } = await setup(t);
  const { done } = await confirmed(run, { goal: { operations: ["fabric/63", "fabric/63"] }, answers: { "g1/body:displayName": value("Supply"), "g2/body:displayName": value("Logistics"), "g2/body:parentDomainId": { returned: returned("g1") } } });
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(sent.map((entry) => entry.body), [{ displayName: "Supply" }, { displayName: "Logistics", parentDomainId: made(1) }]);
});

test("a text the file does not hold is refused before the first write is offered", async (t) => {
  const { sent, run } = await setup(t);
  const reply = await run({ goal: { operations: ["fabric/107", "fabric/646"] }, answers: { "g1/body:displayName": value("Home"), "g2/body:displayName": value("Settings"), "g2/body:definition.parts": { each: [part("variables.json", { path: fixture("variables.json"), fill: { "<MISSING>": returned("g1") } })] } } });
  assert.equal(reply.status, "stopped", JSON.stringify(reply));
  assert.match(JSON.stringify(reply.error), /do not contain|does not contain/u);
  assert.equal(sent.length, 0);
});

test("an optional input is filled by an earlier step only when it is answered, and the plan names every step and field that can fill it", async (t) => {
  const { runtime, sent, run } = await setup(t);
  const home = { "g1/body:displayName": value("Home") };
  const request = { goal: { operations: ["fabric/107", "fabric/304", "fabric/304", "fabric/509"] }, answers: { ...home, "g2/body:displayName": value("One"), "g3/body:displayName": value("Two"), "g4/body:displayName": value("Reader") } };
  const plan = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(plan.runnable, true, JSON.stringify(plan));
  const offered = (ref) => plan.forms[rowsOf(plan.optional).find((row) => row.ref === ref).form].returned;
  assert.deepEqual(offered("g4/body:folderId"), [returned("g2"), returned("g3")]);
  assert.deepEqual(offered("g3/body:parentFolderId"), [returned("g2")]);
  assert.equal((await confirmed(run, request)).done.status, "completed");
  assert.deepEqual(sent.map((entry) => [entry.body.folderId, entry.body.parentFolderId]), Array(4).fill([undefined, undefined]));
  sent.length = 0;
  assert.equal((await confirmed(run, { ...request, answers: { ...request.answers, "g4/body:folderId": { returned: returned("g3") } } })).done.status, "completed");
  assert.equal(sent.at(-1).body.folderId, made(3));
});

test("a field the step does not return is refused with every field it does return, however many", async (t) => {
  const { runtime } = await setup(t);
  const { selectable } = await runtime.planning.form("power-bi/63");
  const request = { goal: { operations: ["power-bi/63", "fabric/107"] }, answers: { "g2/body:displayName": value("Home"), "g2/body:description": { returned: returned("g1", "no such field") } } };
  await assert.rejects(operationHandlers.operation_plan(runtime, request, signal), (error) => {
    assert.deepEqual(treePaths(refusalFacts(error).returns).sort(), selectable.map((path) => path.slice("response:".length)).sort());
    return error.message === "g2/body:description: no such field is not one field that g1 returns.";
  });
});

test("files and inline objects stand in one list: each reaches the request as its own payload, in order, with a file's texts filled", async (t) => {
  const { runtime, sent, run } = await setup(t);
  const settings = { note: "Größe", variables: [] };
  const inline = (path, payload) => ({ path, payload, payloadType: "InlineBase64" });
  const parts = [inline("settings.json", settings), part("variables.json", { path: fixture("variables.json"), fill: { "<WORKSPACE>": returned("g1") } }), inline("notes.txt", Buffer.from("typed").toString("base64")), part("copy.json", fixture("variables.json"))];
  const request = { ...twoCreates, answers: { ...names, "g2/body:definition.parts": { each: parts } } };
  const plan = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(plan.runnable, true, JSON.stringify(plan));
  assert.deepEqual(rowsOf(plan.read_as).filter((row) => row.ref.endsWith("payload")).map((row) => [row.value, row.word]), [["JSON", ["settings.json"]]]);
  const { done } = await confirmed(run, request);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const written = sent.at(-1).body.definition.parts;
  assert.deepEqual(written.map((entry) => entry.path), parts.map((entry) => entry.path));
  assert.deepEqual(JSON.parse(decoded(written[0])), settings);
  assert.equal(decoded(written[1]), (await readFile(fixture("variables.json"), "utf8")).replaceAll("<WORKSPACE>", made(1)));
  assert.equal(decoded(written[2]), "typed");
  assert.equal(decoded(written[3]), await readFile(fixture("variables.json"), "utf8"));
});

test("an inline value beside a file is held to the same checks as in a list without files", async (t) => {
  const { runtime, sent } = await setup(t);
  const beside = [[], [part("variables.json", fixture("variables.json"))]];
  for (const [path, payload] of [["a.txt", "not base64!"], ["a.txt", { variables: [] }], ["a.json", { match: { displayName: "Sales" } }], ["a.json", { returned: returned("g1") }], ["a.json", 5], ["a.json", null]]) {
    const refusals = [];
    for (const files of beside) await assert.rejects(operationHandlers.operation_plan(runtime, { ...twoCreates, answers: { ...names, "g2/body:definition.parts": { each: [{ path, payload, payloadType: "InlineBase64" }, ...files] } } }, signal), (error) => refusals.push([error.code, error.message.replaceAll(/\s*\[?null\]?/gu, "")]) > 0, JSON.stringify(payload));
    assert.deepEqual(refusals[1], refusals[0]);
  }
  for (const each of [[{ path: "a.json", payloadType: "InlineBase64" }, part("variables.json", fixture("variables.json"))], [{ path: { file: fixture("variables.json") }, payload: "e30=", payloadType: "InlineBase64" }]]) {
    await assert.rejects(operationHandlers.operation_plan(runtime, { ...twoCreates, answers: { ...names, "g2/body:definition.parts": { each } } }, signal), /only for a member that takes one.*each as a file or as its content/u);
  }
  assert.equal(sent.length, 0);
});

const twoCreates = { goal: { operations: ["fabric/107", "fabric/646"] } };
const names = { "g1/body:displayName": value("Home"), "g2/body:displayName": value("Settings") };
for (const [name, answers, says] of [
  ["its own step", { "g2/body:description": { returned: returned("g2") } }, /g2 is not an operation of this goal placed before/u],
  ["a later step", { "g1/body:description": { returned: returned("g2") } }, /g2 is not an operation of this goal placed before/u],
  ["a field the step does not return", { "g2/body:description": { returned: returned("g1", "owner") } }, /owner is not one field that g1 returns/u],
  ["a member inside a written list", { "g2/body:definition.parts": { each: [{ path: "variables.json", payload: { returned: returned("g1") }, payloadType: "InlineBase64" }] } }, /not a member inside a list/u],
  ["a file form without texts to fill", { "g2/body:definition.parts": { each: [part("variables.json", { path: fixture("variables.json"), fill: {} })] } }, /a file is given as its path/u],
  ["a file's content under file", { "g2/body:definition.parts": { each: [part("variables.json", { variables: [] })] } }, /content inline, as the object in the member's own place, without file/u],
]) {
  test(`returned is refused, with the reason, for ${name}`, async (t) => {
    const { runtime, sent } = await setup(t);
    await assert.rejects(operationHandlers.operation_plan(runtime, { ...twoCreates, answers: { ...names, ...answers } }, signal), (error) => says.test(error.message));
    assert.equal(sent.length, 0);
  });
}
