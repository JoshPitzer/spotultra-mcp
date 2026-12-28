import assert from "node:assert/strict";
import test from "node:test";
import { isLoaded } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, readCorpusJson, sharedRuntime, signal } from "./support/corpus.mjs";
import { refusedRef } from "./support/refusals.mjs";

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
  for (const text of [format, refused, correction]) assert.ok(message.includes(text), message);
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

test("every value the corpus records as refused is either missing from the offered values or stated with its correction", async () => {
  const runtime = await sharedRuntime();
  const checked = { listed: 0, stated: 0 };
  for (const entry of runtime.catalog.list()) {
    const loaded = runtime.sources.operation(entry.id);
    for (const refusal of isLoaded(loaded) ? loaded.document.service_refusals ?? [] : []) {
      const ref = `g1/${refusal.member}`;
      const reply = await plan(runtime, { goal: { operations: [entry.id] } });
      const lists = formsOf(reply, ref).filter((form) => form.values !== undefined);
      if (lists.length === 0) {
        assert.deepEqual(reply.refused?.[ref], Object.fromEntries(refusal.values.map((value) => [value, refusal.correction])), entry.id);
        assert.equal(reply.if_omitted?.[ref], undefined, entry.id);
        checked.stated += 1;
        continue;
      }
      for (const form of lists) assert.deepEqual(refusal.values.filter((value) => reply.values[form.values].includes(value)), [], entry.id);
      assert.equal(reply.refused?.[ref], undefined, entry.id);
      checked.listed += 1;
    }
  }
  assert.ok(checked.listed > 0 && checked.stated > 0, JSON.stringify(checked));
});

test("an optional input whose every value is refused is not offered, and the plan says once what to do instead", async () => {
  const reply = await plan(await sharedRuntime(), { goal });
  assert.deepEqual(formsOf(reply, format), []);
  const [{ correction }] = readCorpusJson(create, "operation-contract/operation-contract-value-source.json").service_refusals;
  assert.deepEqual(reply.refused, { [format]: { [refused]: correction } });
  assert.equal(JSON.stringify(reply).split(`"${format}"`).length - 1, 1);
});

test("a plan given a refused value is refused with the input, the value and the recorded correction", async () => {
  await assert.rejects(plan(await sharedRuntime(), { goal, answers: { ...answers, [format]: { value: refused } } }), (error) => {
    assert.equal(refusedRef(error), format);
    namesCorrection(error.message);
    return true;
  });
});

test("every recorded refusal is told together with the open questions, before anything else is answered", async () => {
  const runtime = await sharedRuntime();
  let told = 0;
  let accepted = 0;
  for (const entry of runtime.catalog.list()) {
    const loaded = runtime.sources.operation(entry.id);
    const document = isLoaded(loaded) ? loaded.document : undefined;
    for (const { member, values, correction, accepted_then_failed: failsLater } of document?.service_refusals ?? []) for (const value of values) {
      const ref = `g1/${member}`;
      const { error } = await plan(runtime, { goal: { operations: [entry.id] }, answers: { [ref]: { value } } }).then(() => ({}), (failure) => ({ error: failure }));
      assert.equal(error?.code, "answers_refused", `${entry.id} ${value}`);
      assert.ok(error.message.includes(`${ref}: `) && error.message.includes(correction.replace(/\.$/u, "")), error.message);
      const asked = document.members.some((input) => input.required && input.member.startsWith("path_parameters:"));
      assert.equal(error.details.reply.questions !== undefined, asked, entry.id);
      if (failsLater) {
        assert.doesNotMatch(error.message, /refuse|reject/iu);
        accepted += 1;
      }
      told += 1;
    }
  }
  assert.ok(told >= 59, String(told));
  assert.ok(accepted > 0, String(accepted));
});

test("a run whose body holds a looked-up record gives the same correction and sends no write", async (t) => {
  const { runtime, writes } = await reporting(t);
  await assert.rejects(run(runtime, { goal, answers: { ...answers, "g1/body:folderId": { match: { displayName: "Reports" } }, [format]: { value: refused } } }), (error) => {
    assert.equal(error.code, "answers_refused");
    namesCorrection(error.message);
    return true;
  });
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
