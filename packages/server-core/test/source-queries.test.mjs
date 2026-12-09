import assert from "node:assert/strict";
import test from "node:test";
import { conditionalEncodings, serviceRefusalValues } from "../dist/src/sources/index.js";

const id = "fabric/1";
const layer = (entry) => ({ operation: (requested) => requested === id ? entry : undefined });
const loaded = (document) => ({ id, document });

test("source queries distinguish unloaded encodings from an empty answer and tolerate missing refusal rules", () => {
  for (const entry of [undefined, { id, problem: "unavailable" }]) {
    assert.equal(conditionalEncodings(layer(entry), id), undefined);
    assert.deepEqual(serviceRefusalValues(layer(entry), id), []);
  }
  const sources = layer(loaded({ members: [] }));
  assert.deepEqual(conditionalEncodings(sources, id), []);
  assert.deepEqual(serviceRefusalValues(sources, id), []);
  assert.equal(conditionalEncodings(sources, "fabric/2"), undefined);
  assert.deepEqual(serviceRefusalValues(sources, "fabric/2"), []);
});

test("source queries retain member order, condition values and repeated refusal values and read the current entry each time", () => {
  const first = { member: "body:first", as: "base64", when: { member: "body:kind", values: ["B", "A"] } };
  const second = { ...first, member: "body:second" };
  let entry = loaded({
    members: [
      { member: first.member, encoded: { as: first.as, when: first.when } },
      { member: "body:plain" },
      { member: second.member, encoded: { as: second.as, when: second.when } },
    ],
    service_refusals: [{ values: ["B", false, 0] }, { values: ["B", "A"] }],
  });
  const sources = { operation: (requested) => { assert.equal(requested, id); return entry; } };
  assert.deepEqual(conditionalEncodings(sources, id), [first, second]);
  assert.deepEqual(serviceRefusalValues(sources, id), ["B", false, 0, "B", "A"]);
  entry = loaded({ members: [], service_refusals: [] });
  assert.deepEqual(conditionalEncodings(sources, id), []);
  assert.deepEqual(serviceRefusalValues(sources, id), []);
  entry = undefined;
  assert.equal(conditionalEncodings(sources, id), undefined);
  assert.deepEqual(serviceRefusalValues(sources, id), []);
});
