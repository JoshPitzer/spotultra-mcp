import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations } from "./support/generate.mjs";

const readers = liveOperations.flatMap((id) => {
  const contract = contractOf(id);
  const own = contract.response.variants.find((variant) => variant.lifecycle.read?.plane === contract.plane && variant.lifecycle.read.spotultra_id === contract.spotultra_id);
  return contract.method === "GET" && own !== undefined ? [{ id, contract, own }] : [];
});

function service(calls, contract, own, pending) {
  const completion = own.lifecycle.read.completion;
  const member = completion.path.slice(completion.path.indexOf(":") + 1);
  return async (url, init) => {
    calls.push(`${init.method} ${new URL(url).pathname}`);
    return calls.length <= pending ? json({ [member]: completion.pending_values[0] ?? null }, own.status) : json({ [member]: completion.succeeded_values[0] }, 200);
  };
}

const inputOf = (contract) => Object.fromEntries((contract.path_parameters?.members ?? []).map((member, index) => [`path:${member.name}`, guid(index + 1)]));

test("a status read that follows itself, called on its own, answers after that one read; asked to wait it is followed to the end", async (t) => {
  if (readers.length === 0) return t.skip("the corpus declares no status read that follows itself");
  for (const { id, contract, own } of readers) {
    const once = [];
    const api = await corpusRuntime(t, service(once, contract, own, 3));
    const target = { id, operation_sha256: api.catalog.entry(id).contract_sha256, input: inputOf(contract) };
    const reply = await operationHandlers.operation_call(api, target, signal);
    assert.deepEqual([reply.outcome, reply.stop_reason, once.length], ["in_progress", "checked_once", 1], `${id} ${JSON.stringify(reply).slice(0, 300)}`);
    assert.equal(typeof reply.resume_token, "string", id);
    const waited = [];
    const followed = await corpusRuntime(t, service(waited, contract, own, 2));
    const done = await operationHandlers.operation_send(followed, { ...target, operation_sha256: followed.catalog.entry(id).contract_sha256, wait_for_completion: true }, signal);
    assert.deepEqual([done.outcome, waited.length], ["completed", 3], `${id} ${JSON.stringify(done).slice(0, 300)}`);
  }
});
