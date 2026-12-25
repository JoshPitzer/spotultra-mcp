import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun, tableRows, writeRows } from "./support/runs.mjs";
import { treePaths } from "./support/field-tree.mjs";
import { refusalFacts } from "./support/refusals.mjs";

const fixture = (name) => fileURLToPath(new URL(`./fixtures/returned/${name}`, import.meta.url));
const made = (number) => `00000000-0000-4000-8000-00000000000${number}`;
const value = (stated) => ({ value: stated });
const returned = (step, member = "id") => ({ step, member });
const part = (path, file) => ({ path, payload: { file }, payloadType: "InlineBase64" });

async function setup(t) {
  const sent = [];
  const runtime = await corpusRuntime(t, async (url, init = {}) => {
    if ((init.method ?? "GET") === "GET") return json({ value: [] });
    const body = JSON.parse(await new Response(init.body).text());
    sent.push({ path: new URL(String(url)).pathname, body });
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

const byRef = (left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right));
const decoded = (entry) => Buffer.from(entry.payload, "base64").toString();

test("one run creates items that need each other's IDs in inputs of several kinds and inside files, and shows every filled value before it sends", async (t) => {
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
  assert.equal(stops.length, 3);
  assert.deepEqual(writeRows(stops.at(-1)).map((row) => row.operation), ["fabric/509", "fabric/646"]);
  assert.deepEqual(tableRows(stops.at(-1).confirmation.filled_by_earlier_steps).filter((row) => row.ref.includes("body:")).map((row) => [row.ref, row.text, row.value, row.returned_by]).sort(byRef), [
    ["g3/body:description", null, "Notes", "g2"], ["g3/body:folderId", null, made(2), "g2"],
    ["g3/body:definition.parts[].payload", "<WORKSPACE>", made(1), "g1"], ["g3/body:definition.parts[].payload", "<FOLDER>", made(2), "g2"],
    ["g4/body:definition.parts[].payload", "<WORKSPACE>", made(1), "g1"],
  ].sort(byRef));
  const [, , notebook, library] = sent;
  assert.equal(library.body.folderId, undefined);
  assert.deepEqual([notebook.body.folderId, notebook.body.description], [made(2), "Notes"]);
  const filled = async (name, fill) => Object.entries(fill).reduce((text, [mark, id]) => text.replaceAll(mark, id), await readFile(fixture(name), "utf8"));
  assert.equal(decoded(notebook.body.definition.parts[0]), await filled("notebook-content.ipynb", { "<WORKSPACE>": made(1), "<FOLDER>": made(2) }));
  assert.equal(decoded(library.body.definition.parts[0]), await filled("variables.json", { "<WORKSPACE>": made(1) }));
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
  const offered = (ref) => plan.forms[tableRows(plan.optional).find((row) => row.ref === ref).form].returned;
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

const twoCreates = { goal: { operations: ["fabric/107", "fabric/646"] } };
const names = { "g1/body:displayName": value("Home"), "g2/body:displayName": value("Settings") };
for (const [name, answers, says] of [
  ["its own step", { "g2/body:description": { returned: returned("g2") } }, /g2 is not an operation of this goal placed before/u],
  ["a later step", { "g1/body:description": { returned: returned("g2") } }, /g2 is not an operation of this goal placed before/u],
  ["a field the step does not return", { "g2/body:description": { returned: returned("g1", "owner") } }, /owner is not one field that g1 returns/u],
  ["a member inside a written list", { "g2/body:definition.parts": { each: [{ path: "variables.json", payload: { returned: returned("g1") }, payloadType: "InlineBase64" }] } }, /not a member inside a list/u],
  ["a file form without texts to fill", { "g2/body:definition.parts": { each: [part("variables.json", { path: fixture("variables.json"), fill: {} })] } }, /a file is given as its path/u],
]) {
  test(`returned is refused, with the reason, for ${name}`, async (t) => {
    const { runtime, sent } = await setup(t);
    await assert.rejects(operationHandlers.operation_plan(runtime, { ...twoCreates, answers: { ...names, ...answers } }, signal), (error) => says.test(error.message));
    assert.equal(sent.length, 0);
  });
}
