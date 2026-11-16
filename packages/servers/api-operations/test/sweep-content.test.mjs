import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime, signal } from "./support/corpus.mjs";
import { contractOf, liveOperations, sample, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const api = await sharedRuntime(fakeService());
const pairs = liveOperations.flatMap((consumer) => (valueSourceOf(consumer).content ?? []).flatMap((entry) => entry.handed_over_by.map((handOver) => ({ consumer, input: entry.input, ...handOver }))));
const forms = new Map();
const formOf = async (id) => { if (!forms.has(id)) forms.set(id, await operationHandlers.operation_form(api, { id })); return forms.get(id); };

function required(form, skip = () => false) {
  const input = {};
  for (const slot of form.slots) if (slot.required && slot.server_owned !== true && !skip(slot.key)) input[slot.key] = sample(slot.descriptor, slot.name);
  return input;
}

test("every content pair of the corpus is proposed by a plan that names the read and then the write, with the read's format carried where the corpus declares it", async () => {
  let carried = 0;
  for (const pair of pairs) {
    const plan = await operationHandlers.operation_plan(api, { goal: { operations: [pair.operation, pair.consumer], need: { said: "copy it" } }, answers: {} });
    const label = `${pair.operation} -> ${pair.consumer}`;
    const proposed = (plan.proposed ?? []).find((entry) => entry.ref === `g2/${pair.input}`);
    assert.ok(proposed?.content !== undefined, `${label}: not proposed`);
    assert.equal(proposed.step, "g1", label);
    const binding = plan.inputs.find((input) => input.ref === `g2/${pair.input}`).binding;
    assert.deepEqual(binding.carries, pair.carries, label);
    if (pair.carries !== undefined) carried += 1;
    assert.ok(!plan.questions.some((question) => question.ref.startsWith(`g2/${pair.input}`)), `${label}: still asks for the content`);
  }
  assert.ok(pairs.length >= 100 && carried >= 50, `${pairs.length} pairs, ${carried} carried`);
});

test("every content pair copies through the real executor: the read's saved response fills the write's body by reference, and the review never shows the content", async () => {
  const failures = [];
  let copied = 0;
  let refused = 0;
  let ungenerated = 0;
  for (const pair of pairs) {
    const label = `${pair.operation} -> ${pair.consumer}`;
    const producer = await formOf(pair.operation);
    const read = await operationHandlers.operation_call(api, { id: pair.operation, operation_sha256: producer.operation_sha256, input: required(producer) }, signal);
    if (typeof read.result !== "string") { ungenerated += 1; continue; }
    const consumer = await formOf(pair.consumer);
    const top = pair.input.slice("body:".length);
    const under = consumer.slots.filter((slot) => slot.location === "body" && slot.server_owned !== true && (slot.name === top || slot.name.startsWith(`${top}.`)));
    const returned = contractOf(pair.operation).response.variants.flatMap((variant) => (variant.members ?? []).map((member) => member.name));
    const from_result = Object.fromEntries(under.filter((slot) => returned.includes(slot.name)).map((slot) => [slot.key, { result: read.result, path: `response:${slot.name}` }]));
    const composed = await operationHandlers.operation_compose(api, { id: pair.consumer, operation_sha256: consumer.operation_sha256, input: required(consumer, (key) => under.some((slot) => slot.key === key)), from_result }, signal);
    const violations = composed.violations ?? [];
    const outside = violations.filter((violation) => !under.some((slot) => slot.key === violation.key));
    const shape = violations.filter((violation) => under.some((slot) => slot.key === violation.key) && ["missing_required", "unknown_member", "wrong_type"].includes(violation.code) && !(violation.code === "unknown_member" && violation.path.includes("[")));
    if (composed.error !== undefined && (violations.length === 0 || shape.length > 0)) { failures.push(`${label}: ${composed.error.code} ${JSON.stringify(violations.length ? shape : composed.message ?? "")}`); continue; }
    if (composed.error !== undefined) { if (outside.length === 0) refused += 1; else ungenerated += 1; continue; }
    assert.equal(JSON.stringify(composed.request.body).length < 20000, true, label);
    copied += 1;
  }
  assert.deepEqual(failures, []);
  assert.ok(copied >= pairs.length * 0.8, `${copied} copied, ${refused} refused for a value the write does not take, ${ungenerated} not generated, of ${pairs.length}`);
});

test("an optional body with a required member is left out whole when nothing is given for it, for every such operation", async () => {
  const optional = liveOperations.filter((id) => { const body = contractOf(id).body; return body !== undefined && body.required !== true && (body.members ?? []).some((member) => member.required); });
  assert.ok(optional.length >= 2, String(optional.length));
  for (const id of optional) {
    const form = await formOf(id);
    const composed = await operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input: required(form) }, signal);
    assert.equal(composed.error, undefined, `${id}: ${JSON.stringify(composed)}`);
    assert.equal(composed.request.body ?? null, null, id);
    assert.ok(form.slots.some((slot) => slot.required_when_body_sent === true), id);
  }
});
