import assert from "node:assert/strict";
import test from "node:test";
import * as fc from "fast-check";
import { canonicalJson, rowsOf, sameJson } from "../packages/server-core/src/shared/json.ts";

const options = { numRuns: 1000 };
const json = fc.jsonValue({ maxDepth: 4 });

test("canonical JSON preserves data and is stable after parsing", async () => {
  await fc.assert(fc.property(json, (value) => {
    const encoded = canonicalJson(value);
    const decoded = JSON.parse(encoded);
    assert.deepEqual(decoded, JSON.parse(JSON.stringify(value)));
    assert.ok(sameJson(value, decoded));
    assert.equal(canonicalJson(decoded), encoded);
  }), options);
});

test("object order is immaterial but array order is significant", async () => {
  await fc.assert(fc.property(fc.dictionary(fc.string(), json, { maxKeys: 5 }), (row) => {
    const reversed = Object.fromEntries(Object.entries(row).reverse());
    const first = { row, position: 1 };
    const second = { position: 1, row: reversed };
    assert.ok(sameJson(first, second));
    assert.equal(canonicalJson(first), canonicalJson(second));
    assert.equal(sameJson([row, null], [null, row]), false);
  }), options);
});

test("response rows keep only objects in their original order", async () => {
  await fc.assert(fc.property(fc.array(json, { maxLength: 16 }), (items) => {
    const expected = items.filter((value) => value !== null && typeof value === "object" && !Array.isArray(value));
    assert.deepEqual(rowsOf(items), expected);
  }), options);
});
