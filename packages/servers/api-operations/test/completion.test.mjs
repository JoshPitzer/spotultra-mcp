import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations, sample, setDotted } from "./support/generate.mjs";
import { expandedForm } from "./support/form-replies.mjs";

const success = (status) => status >= 200 && status <= 299;
const variantsOf = (id) => contractOf(id).response.variants.filter((variant) => success(variant.status));
const continued = liveOperations.flatMap((id) => variantsOf(id).filter((variant) => variant.lifecycle.continuation !== undefined).map((variant) => ({ id, variant })));
const settledAtOnce = liveOperations.flatMap((id) => variantsOf(id).filter((variant) => variant.lifecycle.read?.initial !== undefined).map((variant) => ({ id, variant })));

async function prepared(api, id) {
  const form = expandedForm(await operationHandlers.operation_form(api, { id }));
  const input = {};
  for (const slot of form.slots ?? []) if (slot.required && !slot.server_owned) input[slot.key] = /Id$/u.test(slot.name) ? guid(5) : sample(slot.descriptor, slot.name);
  return { id, input };
}

const send = (api, made) => operationHandlers.operation_call(api, { ...made, wait_for_completion: false }, signal);
const unsent = (reply, calls) => calls.length === 0 && reply.error !== undefined;

test("a write whose contract declares a continuation: with the token the step succeeded and the action is not complete, the next request is named and nothing more is sent; without it the write is complete, for every such answer the corpus declares", async (t) => {
  const calls = [];
  const state = {};
  const api = await corpusRuntime(t, async (url, init) => { calls.push(init.method); return json(undefined, state.status, state.headers); });
  const proven = [];
  for (const { id, variant } of continued) {
    const { header, to } = variant.lifecycle.continuation;
    for (const token of ["next-token", undefined]) {
      const made = await prepared(api, id);
      Object.assign(state, { status: variant.status, headers: token === undefined ? {} : { [header]: token } });
      calls.length = 0;
      const reply = await send(api, made);
      if (unsent(reply, calls)) continue;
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
    const made = await prepared(api, id);
    Object.assign(state, answer(read.completion.succeeded_values[0]));
    calls.length = 0;
    const done = await send(api, made);
    if (unsent(done, calls)) continue;
    assert.deepEqual([done.outcome, done.operation_complete, done.follow_up_requests, done.resume_token, calls.length], ["completed", true, 0, undefined, 1], `${id} ${variant.status}: ${JSON.stringify(done).slice(0, 300)}`);
    const pendingValue = read.completion.pending_values[0];
    if (pendingValue !== undefined) {
      Object.assign(state, answer(pendingValue));
      calls.length = 0;
      const waiting = await send(api, made);
      assert.deepEqual([waiting.outcome, waiting.operation_complete, waiting.follow_up_requests, typeof waiting.resume_token, calls.length], ["in_progress", false, 0, "string", 1], `${id} ${variant.status}`);
      assert.equal(typeof waiting.status_read?.id, "string", id);
    }
    proven.push(`${id} ${variant.status}`);
  }
  t.diagnostic(`initial states proven: ${proven.join(", ") || "none declared"}; not sent: ${settledAtOnce.length - proven.length}`);
});

test("binary reads use their actual statuses and append remains accepted without tracking", () => {
  for (const [id, statuses] of [["onelake/11", [200, 202, 206]], ["onelake/43", [200, 206]]]) {
    const variants = variantsOf(id);
    assert.deepEqual(variants.map((v) => v.status), statuses);
    for (const variant of variants) {
      assert.equal(variant.root.type, "binary");
      assert.equal(variant.lifecycle.kind, "terminal");
    }
  }
  assert.deepEqual(variantsOf("onelake/49").map((v) => [v.status, v.lifecycle.kind]), [[202, "accepted_untrackable"]]);
});

test("work found through its Location is named in the reply when the call does not wait, for every operation that follows one", async (t) => {
  const followed = liveOperations.flatMap((id) => contractOf(id).response.variants.flatMap(({ status, lifecycle }) => (lifecycle.reads ?? [lifecycle.read]).filter((read) => read?.completion !== undefined && read.target?.header === "Location" && read.target.origin === undefined).map((read) => ({ id, status, read }))));
  const named = [];
  for (const { id, status, read } of followed) {
    const linked = contractOf(`${read.plane === "Fabric" ? "fabric" : "power-bi"}/${read.spotultra_id}`);
    const location = `https://${linked.host}${linked.path.replace(/\{(\w+)\}/gu, (_whole, name) => read.bindings.some((binding) => binding.to === `path:${name}`) ? guid(1) : guid(9))}`;
    const api = await corpusRuntime(t, async () => new Response(null, { status, headers: { location } }));
    const made = await prepared(api, id);
    for (const key of Object.keys(made.input ?? {})) if (key.startsWith("path:") && /Id$/u.test(key)) made.input[key] = guid(1);
    const reply = await send(api, made);
    if (reply.resume_token === undefined) continue;
    assert.equal(reply.status_read?.id.split("/")[1], read.spotultra_id, `${id}: ${JSON.stringify(reply).slice(0, 300)}`);
    const given = [...linked.path.matchAll(/\{(\w+)\}/gu)].every(([, name]) => read.bindings.some((binding) => binding.to === `path:${name}`));
    assert.equal(Object.values(reply.status_read.input).includes(guid(9)), !given, id);
    named.push(id);
  }
  t.diagnostic(named.join(", "));
  assert.ok(named.length >= 8, named.join(", "));
});
