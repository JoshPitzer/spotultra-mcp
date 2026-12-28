import assert from "node:assert/strict";
import test from "node:test";
import { requestMember, requestsConfig } from "@spotultra/server-core";
import { planningConfig } from "../dist/src/planning/config.js";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, corpusSweep, json, signal } from "./support/corpus.mjs";
import { contractOf, liveOperations, sampleFor } from "./support/generate.mjs";
import { expandedForm } from "./support/form-replies.mjs";
import { planOf } from "./support/plan-groups.mjs";
import { refusedAs } from "./support/refusals.mjs";

const { codes } = requestsConfig.violations;
const { reasons } = planningConfig.errors;
const says = (value) => { const [before, between, after] = requestsConfig.fixed_values.refused; return before + JSON.stringify(value) + between + typeof value + after; };
const other = (value) => typeof value === "boolean" ? !value : `${value}-other`;
const sections = { host: "host_parameters", path: "path_parameters", query: "query_parameters", header: "header_parameters", body: "body" };

function fixedInputs(id, fixedQuery) {
  const contract = contractOf(id);
  const declared = Object.entries(sections).flatMap(([location, section]) => (contract[section]?.members ?? []).filter((member) => member.fixed_value !== undefined).map((member) => ({ key: `${location}:${member.name}`, value: member.fixed_value })));
  const inPath = Object.entries(fixedQuery).map(([name, value]) => ({ key: `query:${name}`, value }));
  const derived = (contract.body?.discriminators ?? []).filter((entry) => entry.derived_value !== undefined).map((entry) => ({ key: `body:${entry.path}`, value: entry.derived_value, beside: entry.branches.find((branch) => branch.value === entry.derived_value).required.map((member) => `body:${member}`) }));
  return [...declared, ...inPath, ...derived];
}

async function setup(t) {
  const calls = [];
  const runtime = await corpusRuntime(t, async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: { ...init.headers }, body: init.body == null ? undefined : await new Response(init.body).text() });
    return json({ error: { code: "NotStubbed" } }, 404);
  });
  const fixing = liveOperations.map((id) => ({ id, fixed: fixedInputs(id, runtime.catalog.entry(id).fixed_query) })).filter(({ fixed }) => fixed.length > 0);
  return { calls, runtime, fixing };
}

test("every input SpotUltra fixes, in every operation of the corpus: operation_call takes the same value and sends the same request, and refuses another before sending, naming the input and the correct value", corpusSweep, async (t) => {
  const { calls, runtime, fixing } = await setup(t);
  const counts = { operations: fixing.length, inputs: 0, sent: 0 };
  for (const { id, fixed } of fixing) {
    const form = expandedForm(await operationHandlers.operation_form(runtime, { id }));
    const slots = new Map(form.slots.map((slot) => [slot.key, slot]));
    const needed = new Set([...form.slots.filter((slot) => slot.server_owned !== true && (slot.required || slot.required_when_body_sent)).map((slot) => slot.key), ...fixed.flatMap(({ beside = [] }) => beside)]);
    const base = Object.fromEntries([...needed].map((key) => [key, sampleFor(id, slots.get(key))]));
    const call = async (extra) => {
      calls.length = 0;
      const { execution_metrics: _metrics, ...reply } = await operationHandlers.operation_call(runtime, { id, input: { ...base, ...extra } }, signal);
      return { reply, sent: [...calls] };
    };
    const plain = await call({});
    if (plain.sent.length > 0) counts.sent += 1;
    for (const { key, value } of fixed) {
      counts.inputs += 1;
      assert.equal(slots.get(key)?.server_owned, true, `${id} ${key}`);
      const same = await call({ [key]: value });
      assert.deepEqual(same.sent, plain.sent, `${id} ${key}`);
      if (plain.sent.length === 0) assert.deepEqual(same.reply, plain.reply, `${id} ${key}`);
      const refused = await call({ [key]: other(value) });
      assert.equal(refused.sent.length, 0, `${id} ${key}`);
      assert.equal(refused.reply.error.code, requestsConfig.errors.compose_refused, `${id} ${key}`);
      assert.deepEqual(refused.reply.violations.filter((violation) => violation.key === key), [{ key, path: key.slice(key.indexOf(":") + 1), code: codes.fixed_value, says: says(value) }], `${id} ${key}`);
    }
    const all = await call(Object.fromEntries(fixed.map(({ key, value }) => [key, value])));
    assert.deepEqual(all.sent, plain.sent, id);
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.operations >= 160 && counts.sent >= 145, JSON.stringify(counts));
});

test("every input SpotUltra fixes, in every operation of the corpus: a plan answered with the same value is the plan without the answer, and another value is refused with the correct one", corpusSweep, async (t) => {
  const { runtime, fixing } = await setup(t);
  const counts = { operations: fixing.length, inputs: 0 };
  const planned = async (id, answers) => {
    const { plan_sha256: _digest, ...plan } = await planOf(runtime, { goal: { operations: [id] }, answers });
    return plan;
  };
  for (const { id, fixed } of fixing) {
    const plain = await planned(id, {});
    for (const { key, value } of fixed) {
      counts.inputs += 1;
      const ref = `g1/${requestMember(key)}`;
      for (const answer of [{ value }, value]) assert.deepEqual(await planned(id, { [ref]: answer }), plain, `${id} ${ref}`);
      for (const answer of [{ value: other(value) }, other(value), { id: "x" }]) await assert.rejects(planned(id, { [ref]: answer }), refusedAs(ref, says(value)), `${id} ${ref}`);
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.operations >= 160, JSON.stringify(counts));
});

test("a plan answer for an owned input with no fixed value is still not answerable", async (t) => {
  const { runtime, fixing } = await setup(t);
  const planning = { ...runtime.planning, form: async (id) => ({ ...await runtime.planning.form(id), fixed_values: new Map() }) };
  const { id, fixed: [{ key, value }] } = fixing[0];
  const ref = `g1/${requestMember(key)}`;
  await assert.rejects(buildPlan(planning, parsePlanRequest({ goal: { operations: [id] }, answers: { [ref]: { value } } })), refusedAs(ref, reasons.not_answerable));
});
