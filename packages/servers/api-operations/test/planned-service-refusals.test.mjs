import assert from "node:assert/strict";
import test from "node:test";
import { isLoaded } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, readCorpusJson, sharedRuntime, signal } from "./support/corpus.mjs";

const workspace = "11111111-2222-4333-8444-000000000001";
const folder = "11111111-2222-4333-8444-000000000002";
const create = "fabric/677";
const format = "g1/body:definition.format";
const refused = "PaginatedReportDefinition";
const goal = { operations: [create] };
const answers = {
  "g1/path_parameters:workspaceId": { match: { displayName: "Sales" } },
  "g1/body:displayName": { value: "Monthly" },
  "g1/body:definition.parts": { each: [{ path: "Monthly.rdl", payload: Buffer.from("<Report/>").toString("base64"), payloadType: "InlineBase64" }] },
};
const plan = (runtime, request) => operationHandlers.operation_plan(runtime, request, signal);
const run = (runtime, request) => operationHandlers.operation_run(runtime, request, signal);
const formsOf = (reply, ref) => ["questions", "optional"].flatMap((name) => {
  const table = reply[name];
  return (table?.rows ?? []).filter((row) => row[table.columns.indexOf("ref")] === ref).map((row) => reply.forms[row[table.columns.indexOf("form")]]);
});

function namesCorrection(message) {
  const [{ correction }] = readCorpusJson(create, "operation-contract/operation-contract-value-source.json").service_refusals;
  for (const text of ["body:definition.format", refused, correction]) assert.ok(message.includes(text), message);
}

async function reporting(t) {
  const writes = [];
  const runtime = await corpusRuntime(t, async (address, init) => {
    if (init?.method === "POST") { writes.push(String(address)); return json({ id: workspace, type: "PaginatedReport" }, 201); }
    if (new URL(address).pathname.endsWith("/folders")) return json({ value: [{ id: folder, displayName: "Reports", workspaceId: workspace }] });
    return json({ value: [{ id: workspace, displayName: "Sales", type: "Workspace" }] });
  });
  return { runtime, writes };
}

test("no plan offers a value the corpus records as refused for that input", async () => {
  const runtime = await sharedRuntime();
  let checked = 0;
  for (const entry of runtime.catalog.list()) {
    const loaded = runtime.sources.operation(entry.id);
    for (const refusal of isLoaded(loaded) ? loaded.document.service_refusals ?? [] : []) {
      const reply = await plan(runtime, { goal: { operations: [entry.id] } });
      for (const form of formsOf(reply, `g1/${refusal.member}`)) {
        const values = typeof form.values === "string" ? reply.values[form.values] : form.values;
        assert.ok(values.length > 0, entry.id);
        assert.deepEqual(refusal.values.filter((value) => values.includes(value)), [], entry.id);
      }
      checked += 1;
    }
  }
  assert.ok(checked > 0);
});

test("an optional input whose every value is refused is not offered anywhere in the plan", async () => {
  const reply = await plan(await sharedRuntime(), { goal });
  assert.equal(JSON.stringify(reply).includes(format), false);
});

test("a plan given a refused value is refused with the input, the value and the recorded correction", async () => {
  await assert.rejects(plan(await sharedRuntime(), { goal, answers: { ...answers, [format]: { value: refused } } }), (error) => {
    namesCorrection(error.message);
    return true;
  });
});

test("a run whose body holds a looked-up record gives the same correction and sends no write", async (t) => {
  const { runtime, writes } = await reporting(t);
  const reply = await run(runtime, { goal, answers: { ...answers, "g1/body:folderId": { match: { displayName: "Reports" } }, [format]: { value: refused } } });
  assert.equal(reply.error?.code, "compose_refused", JSON.stringify(reply));
  namesCorrection(reply.error.message);
  assert.deepEqual(writes, []);
});

test("a value that is not in the published list is told to be left out when the service accepts none", async () => {
  await assert.rejects(plan(await sharedRuntime(), { goal, answers: { ...answers, [format]: { value: "RDL" } } }), (error) => {
    assert.match(JSON.stringify({ message: error.message, ...error }), /leave it out/);
    return true;
  });
});

test("the same request without the refused value reaches confirmation", async (t) => {
  const { runtime, writes } = await reporting(t);
  const reply = await run(runtime, { goal, answers });
  assert.equal(reply.status, "needs_confirmation", JSON.stringify(reply));
  assert.deepEqual(writes, []);
});
