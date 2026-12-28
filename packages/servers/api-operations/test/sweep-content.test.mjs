import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime, signal } from "./support/corpus.mjs";
import { contractOf, liveOperations, sampleFor, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { inputEntries, questionOf, rowsOf } from "./support/plan-groups.mjs";
import { buildPlan, parsePlanRequest, planView } from "../dist/src/planning/index.js";
import { expandedForm } from "./support/form-replies.mjs";

const sent = [];
const service = fakeService(sent);
const api = await sharedRuntime(async (url, init) => service(url, { ...init, body: init.body == null ? init.body : await new Response(init.body).text() }));
const pairs = liveOperations.flatMap((consumer) => (valueSourceOf(consumer).content ?? []).flatMap((entry) => entry.handed_over_by.map((handOver) => ({ consumer, input: entry.input, ...handOver }))));
const forms = new Map();
const planned = async (request) => {
  const internal = await buildPlan(api.planning, parsePlanRequest(request));
  return { internal, reply: planView(internal) };
};
const formOf = async (id) => { if (!forms.has(id)) forms.set(id, expandedForm(await operationHandlers.operation_form(api, { id }))); return forms.get(id); };

function required(id, form, skip = () => false) {
  const input = {};
  for (const slot of form.slots) if (slot.required && slot.server_owned !== true && !skip(slot.key)) input[slot.key] = sampleFor(id, slot);
  return input;
}

test("every content pair of the corpus is proposed by a plan that names the read and then the write, with the read's format carried where the corpus declares it", async () => {
  let carried = 0;
  for (const pair of pairs) {
    const { internal: plan, reply } = await planned({ goal: { operations: [pair.operation, pair.consumer] }, answers: {} });
    const label = `${pair.operation} -> ${pair.consumer}`;
    const proposed = plan.proposed.find((entry) => entry.ref === `g2/${pair.input}`);
    assert.ok(proposed?.content !== undefined, `${label}: not proposed`);
    assert.equal(proposed.step, "g1", label);
    const binding = inputEntries(plan).find((input) => input.ref === `g2/${pair.input}`).binding;
    assert.deepEqual(binding.carries, pair.carries, label);
    if (pair.carries !== undefined) carried += 1;
    assert.ok(!rowsOf(reply.questions).some((question) => question.ref.startsWith(`g2/${pair.input}`)), `${label}: still asks for the content`);
    assert.equal(reply.proposed, undefined, label);
    assert.ok(![...rowsOf(reply.written_lists), ...plan.unopened].some((offer) => offer.ref.replace("/choice:", "/").startsWith(`g2/${pair.input}`)), `${label}: still offers the content to write`);
    assert.equal(reply.definitions, undefined, label);
  }
  assert.ok(pairs.length >= 100 && carried >= 50, `${pairs.length} pairs, ${carried} carried`);
});

test("every content pair copies through the real executor: the read's saved response fills the write's body by reference, the write is sent, and its reply never echoes the content; a returned value the write is known to refuse stops it before sending, with the recorded correction", async () => {
  const failures = [];
  let copied = 0;
  let refused = 0;
  let stopped = 0;
  let ungenerated = 0;
  for (const pair of pairs) {
    const label = `${pair.operation} -> ${pair.consumer}`;
    const producer = await formOf(pair.operation);
    const read = await operationHandlers.operation_call(api, { id: pair.operation, input: required(pair.operation, producer) }, signal);
    if (typeof read.result !== "string") { ungenerated += 1; continue; }
    const consumer = await formOf(pair.consumer);
    const top = pair.input.slice("body:".length);
    const under = consumer.slots.filter((slot) => slot.location === "body" && slot.server_owned !== true && (slot.name === top || slot.name.startsWith(`${top}.`)));
    const returned = contractOf(pair.operation).response.variants.flatMap((variant) => (variant.members ?? []).map((member) => member.name));
    const from_result = Object.fromEntries(under.filter((slot) => returned.includes(slot.name)).map((slot) => [slot.key, { result: read.result, path: `response:${slot.name}` }]));
    const before = sent.length;
    const reply = await operationHandlers.operation_call(api, { id: pair.consumer, input: required(pair.consumer, consumer, (key) => under.some((slot) => slot.key === key)), from_result }, signal);
    const recorded = (valueSourceOf(pair.consumer).service_refusals ?? []).filter((refusal) => from_result[refusal.member] !== undefined);
    if (reply.refusals !== undefined) {
      assert.equal(sent.length, before, label);
      assert.ok(reply.refusals.length > 0 && reply.refusals.every((refusal) => recorded.some((entry) => entry.member === refusal.member && entry.values.includes(refusal.value) && entry.correction === refusal.correction)), `${label}: ${JSON.stringify(reply)}`);
      stopped += 1;
      continue;
    }
    const violations = reply.violations ?? [];
    const outside = violations.filter((violation) => !under.some((slot) => slot.key === violation.key));
    const shape = violations.filter((violation) => under.some((slot) => slot.key === violation.key) && ["missing_required", "unknown_member", "wrong_type"].includes(violation.code) && !(violation.code === "unknown_member" && violation.path.includes("[")));
    if (sent.length === before && reply.error !== undefined && (violations.length === 0 || shape.length > 0)) { failures.push(`${label}: ${reply.error.code} ${JSON.stringify(violations.length ? shape : reply.message ?? "")}`); continue; }
    if (sent.length === before) { if (outside.length === 0) refused += 1; else ungenerated += 1; continue; }
    assert.ok((sent[before].body ?? "").length > 0, `${label}: no body was sent`);
    assert.equal(JSON.stringify(reply).length < 20000, true, label);
    copied += 1;
  }
  assert.deepEqual(failures, []);
  assert.ok(copied >= pairs.length * 0.8, `${copied} copied, ${stopped} stopped for a value the service is known to refuse, ${refused} refused for a value the write does not take, ${ungenerated} not generated, of ${pairs.length}`);
});

test("an optional body with a required member is left out whole when nothing is given for it, for every such operation", async () => {
  const optional = liveOperations.filter((id) => { const body = contractOf(id).body; return body !== undefined && body.required !== true && (body.members ?? []).some((member) => member.required); });
  assert.ok(optional.length >= 2, String(optional.length));
  for (const id of optional) {
    const form = await formOf(id);
    const before = sent.length;
    const reply = await operationHandlers.operation_call(api, { id, input: required(id, form) }, signal);
    assert.equal(reply.error, undefined, `${id}: ${JSON.stringify(reply)}`);
    assert.ok(sent.length > before, id);
    assert.equal(sent[before].body ?? null, null, id);
    assert.ok(form.slots.some((slot) => slot.required_when_body_sent === true), id);
  }
});

test("a record a one-time write creates is never proposed as the source of a read whose content a later goal copies, for every content pair whose read takes such a record", async () => {
  let checked = 0;
  for (const pair of pairs) {
    const taking = valueSourceOf(pair.operation).members.filter((member) => member.kind === "identity" && (member.source?.handed_over_by ?? []).some((handOver) => (handOver.unbound ?? []).length === 0));
    for (const member of taking.slice(0, 1)) {
      const producer = member.source.handed_over_by.find((handOver) => (handOver.unbound ?? []).length === 0).operation;
      if (contractOf(producer).method === "GET" || !liveOperations.includes(producer)) continue;
      const { internal: plan } = await planned({ goal: { operations: [producer, pair.operation, pair.consumer] }, answers: {} });
      const input = inputEntries(plan).find((entry) => entry.ref === `g2/${member.member}`);
      assert.notEqual(input?.state, "supplied_by_step", `${producer} -> ${pair.operation} -> ${pair.consumer}: ${member.member} is read from the record just created`);
      assert.ok(!plan.proposed.some((entry) => entry.ref === `g2/${member.member}`), `${pair.operation} ${member.member}`);
      const later = inputEntries(plan).find((entry) => entry.ref === `g3/${member.member}` && entry.state === "supplied_by_step");
      if (later !== undefined) assert.equal(later.binding.step, "g1", pair.consumer);
      checked += 1;
    }
  }
  assert.ok(checked >= 60, String(checked));
});

test("a goal that cannot take the read planned before it says which reads the corpus pairs with its content, for every write that takes content", async () => {
  const consumers = [...new Set(pairs.map((pair) => pair.consumer))];
  const reads = [...new Set(pairs.map((pair) => pair.operation))];
  let checked = 0;
  for (const consumer of consumers) {
    const own = new Set(pairs.filter((pair) => pair.consumer === consumer).map((pair) => pair.operation));
    const other = reads.find((read) => !own.has(read) && valueSourceOf(read).members.some((member) => member.kind === "identity" && member.required && member.source?.operation !== undefined && member.many === undefined && !member.member.includes("[]")));
    if (other === undefined) continue;
    const setInput = valueSourceOf(other).members.filter((member) => member.kind === "identity" && member.required && member.source?.operation !== undefined).at(-1);
    const { internal: plan, reply } = await planned({ goal: { operations: [other, consumer] }, answers: { [`g1/${setInput.member}`]: { set: "all" } } });
    const question = plan.questions.find((entry) => /Its content can be copied/u.test(entry.why ?? ""));
    if (question === undefined) continue;
    const said = question.why;
    const guidance = said.slice(said.indexOf("Its content can be copied"));
    assert.ok(questionOf(reply, question.ref).ask.endsWith(guidance), `${other} -> ${consumer}: the reply asks with the guidance`);
    for (const read of own) assert.ok(said.includes(`(${read})`), `${other} -> ${consumer}: names ${read}: ${said}`);
    assert.match(said, /Its content can be copied from a read the corpus pairs with it/u);
    checked += 1;
  }
  assert.ok(checked >= 20, `${checked} of ${consumers.length}`);
});
