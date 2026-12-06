import assert from "node:assert/strict";
import test from "node:test";
import { choiceScope, heldIdentity, progressPlace, relocatedItem } from "../dist/src/runs/run-facts.js";

const item = (record, identity, name = "Sales") => ({ index: 0, name, record, identity, steps: new Map() });
const runOf = (items) => ({ plan: { steps: [], set: undefined, sets: [] }, once: undefined, items });

test("two records with no ID and one name are told apart by their content", () => {
  const north = item({ name: "Sales", region: "north" }, null);
  const south = item({ name: "Sales", region: "south" }, null);
  const run = runOf([north, south]);
  assert.notEqual(choiceScope(run, north, undefined), choiceScope(run, south, undefined));
  assert.equal(choiceScope(run, item({ name: "Sales", region: "north" }, null), undefined), choiceScope(run, north, undefined));
});

test("a record with no ID that no other shares a name with keeps the scope it had, even when its content changes", () => {
  const before = item({ name: "Sales", status: "draft" }, null);
  const after = item({ name: "Sales", status: "published" }, null);
  const other = item({ name: "Costs" }, null, "Costs");
  assert.equal(heldIdentity(runOf([before, other]), before), null);
  assert.equal(choiceScope(runOf([before, other]), before, undefined), choiceScope(runOf([after, other]), after, undefined));
});

test("a record with an ID is told apart by its ID alone", () => {
  const run = runOf([item({ a: 1 }, "ws-1"), item({ a: 2 }, "ws-1")]);
  assert.equal(heldIdentity(run, item({ a: 1 }, "ws-1")), "ws-1");
  assert.equal(choiceScope(run, item({ a: 1 }, "ws-1"), undefined), choiceScope(run, item({ a: 2 }, "ws-1"), undefined));
});

test("a progress line of a record with no ID records a digest of the record, and one with an ID does not", () => {
  const run = runOf([]);
  assert.match(progressPlace(run, item({ region: "north" }, null), "g1").record_digest, /^[a-f0-9]{64}$/u);
  assert.equal(progressPlace(run, item({ region: "north" }, "id-1"), "g1").record_digest, undefined);
});

test("a restored line of a record with no ID finds that record where it now stands, also among records a staged scope added after the first lookup", () => {
  const run = runOf([]);
  const placedAt = item({ region: "north" }, null);
  const moved = { ...item({ region: "south" }, null), index: 1 };
  const line = { ...progressPlace(run, moved, "g1"), event: "settled", item: 0 };
  assert.equal(relocatedItem(run, placedAt, line), placedAt);
  run.items.push(placedAt, moved);
  assert.equal(relocatedItem(run, placedAt, line), moved);
  assert.equal(relocatedItem(run, moved, line), moved);
});
