import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations, sample, setDotted } from "./support/generate.mjs";
import { assemblyConfig } from "@spotultra/server-core";

const success = (status) => status >= 200 && status <= 299;
const variantsOf = (id) => contractOf(id).response.variants.filter((variant) => success(variant.status));
const continued = liveOperations.flatMap((id) => variantsOf(id).filter((variant) => variant.lifecycle.continuation !== undefined).map((variant) => ({ id, variant })));
const settledAtOnce = liveOperations.flatMap((id) => variantsOf(id).filter((variant) => variant.lifecycle.read?.initial !== undefined).map((variant) => ({ id, variant })));

async function composed(api, id) {
  const form = await operationHandlers.operation_form(api, { id });
  const input = {};
  for (const slot of form.slots ?? []) if (slot.required && !slot.server_owned) input[slot.key] = /Id$/u.test(slot.name) ? guid(5) : sample(slot.descriptor, slot.name);
  const reply = await operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input }, signal);
  return reply.digest === undefined ? undefined : { digest: reply.digest, input };
}

const send = (api, digest) => operationHandlers.operation_send(api, { digest, wait_for_completion: false }, signal);

test("a write whose contract declares a continuation: with the token the step succeeded and the action is not complete, the next request is named and nothing more is sent; without it the write is complete, for every such answer the corpus declares", async (t) => {
  const calls = [];
  const state = {};
  const api = await corpusRuntime(t, async (url, init) => { calls.push(init.method); return json(undefined, state.status, state.headers); });
  const proven = [];
  for (const { id, variant } of continued) {
    const { header, to } = variant.lifecycle.continuation;
    for (const token of ["next-token", undefined]) {
      const made = await composed(api, id);
      if (made === undefined) continue;
      Object.assign(state, { status: variant.status, headers: token === undefined ? {} : { [header]: token } });
      calls.length = 0;
      const reply = await send(api, made.digest);
      assert.equal(calls.length, 1, id);
      assert.equal(reply.resume_token, undefined, id);
      if (token === undefined) { assert.deepEqual([reply.outcome, reply.operation_complete, reply.next_request], ["completed", true, undefined], `${id} ${variant.status}`); continue; }
      assert.deepEqual([reply.outcome, reply.stop_reason, reply.operation_complete, reply.complete], ["continuation_pending", "continuation_returned", false, false], `${id} ${variant.status}`);
      assert.equal(reply.next_request.id, id);
      assert.equal(reply.next_request.input[to], token);
      for (const [slot, value] of Object.entries(reply.next_request.input)) assert.ok(slot === to || (slot.startsWith("path:") && made.input[slot] === value), `${id} ${slot}`);
      proven.push(`${id} ${variant.status}`);
    }
  }
  t.diagnostic(`continuations proven: ${proven.join(", ") || "none declared"}`);
  assert.equal(proven.length, continued.length);
});

test("a followed answer that already gives a settled state is settled with no read, and one that gives a pending state is not complete, for every answer the corpus declares an initial state for", async (t) => {
  const calls = [];
  const state = {};
  const api = await corpusRuntime(t, async (url, init) => { calls.push(init.method); return json(state.body, state.status, state.headers); });
  const proven = [];
  for (const { id, variant } of settledAtOnce) {
    const read = variant.lifecycle.read;
    const answer = (value) => {
      const body = {};
      const headers = {};
      const put = (address, entry) => { if (address.startsWith("response_header:")) headers[address.slice("response_header:".length)] = entry; else setDotted(body, address.slice("response:".length), entry); };
      for (const binding of read.bindings.filter((entry) => entry.from.startsWith("response"))) put(binding.from, guid(9));
      if (read.match !== undefined) put(read.match.from, guid(8));
      put(read.initial, value);
      return { status: variant.status, body: Object.keys(body).length ? body : undefined, headers };
    };
    const made = await composed(api, id);
    if (made === undefined) continue;
    Object.assign(state, answer(read.completion.succeeded_values[0]));
    calls.length = 0;
    const done = await send(api, made.digest);
    assert.deepEqual([done.outcome, done.operation_complete, done.follow_up_requests, done.resume_token, calls.length], ["completed", true, 0, undefined, 1], `${id} ${variant.status}: ${JSON.stringify(done).slice(0, 300)}`);
    const pendingValue = read.completion.pending_values[0];
    if (pendingValue !== undefined) {
      const again = await composed(api, id);
      Object.assign(state, answer(pendingValue));
      calls.length = 0;
      const waiting = await send(api, again.digest);
      assert.deepEqual([waiting.outcome, waiting.operation_complete, waiting.follow_up_requests, typeof waiting.resume_token, calls.length], ["in_progress", false, 0, "string", 1], `${id} ${variant.status}`);
      assert.equal(typeof waiting.status_read?.id, "string", id);
    }
    proven.push(`${id} ${variant.status}`);
  }
  t.diagnostic(`initial states proven: ${proven.join(", ") || "none declared"}; not composed: ${settledAtOnce.length - proven.length}`);
});

test("every success status a wire policy admits beside the contract is reviewed: it names a declared answer, records what the source and the documentation say with evidence, and never lands on an answer that is followed or continued", (t) => {
  const aliased = [];
  for (const id of liveOperations) {
    const policy = assemblyConfig.wire_policies.operations[id];
    for (const [observed, declared] of Object.entries(policy?.response_status_aliases ?? {})) {
      if (!success(Number(observed))) continue;
      const variant = contractOf(id).response.variants.find((candidate) => candidate.status === declared);
      assert.ok(variant !== undefined, `${id}: ${observed} names the undeclared answer ${declared}`);
      assert.equal(contractOf(id).response.variants.some((candidate) => candidate.status === Number(observed)), false, `${id}: ${observed} is declared and aliased`);
      const reviewed = (policy.discrepancies ?? []).filter((entry) => entry.field.startsWith("response.variants") && entry.documented.includes(observed) && entry.resolution.length > 0);
      assert.equal(reviewed.length, 1, `${id}: ${observed} has no reviewed discrepancy`);
      assert.ok((policy.evidence ?? []).length > 0, `${id}: ${observed} has no evidence`);
      assert.deepEqual(variant.lifecycle, { kind: "terminal" }, `${id}: ${observed} is read as an answer that is followed or continued`);
      aliased.push(`${id} ${observed}->${declared}`);
    }
  }
  t.diagnostic(`aliases reviewed: ${aliased.join(", ")}`);
  assert.ok(aliased.length > 0);
});
