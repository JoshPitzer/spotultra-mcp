import assert from "node:assert/strict";
import test from "node:test";
import { matchingItems, valueMeets } from "../dist/src/execution/collection.js";
import { allMet, valuesAt } from "../dist/src/shared/addresses.js";

const collection = { members: ["value"], prefix: "response:value[]." };
const items = [
  { id: "1", tags: [{ displayName: "Finance" }, { displayName: "Other" }], owner: { name: "Ann" }, labels: ["a", "b"] },
  { id: "2", tags: [{ displayName: "finance" }], owner: { name: "ann" } },
  { id: "3", tags: [] },
  { id: "4" },
  { id: "5", tags: { displayName: "Finance" } },
];

function ids(conditions, search, searchable = []) {
  return matchingItems(items, collection, conditions, search, searchable).map((item) => item.id);
}

test("the operation_result filter keeps its behaviour on the shared walker: any element, exact equality, absent or empty arrays match nothing", () => {
  assert.deepEqual(ids([{ path: "response:value[].tags[].displayName", equals: "Finance" }]), ["1"]);
  assert.deepEqual(ids([{ path: "response:value[].tags[].displayName", contains: "FIN" }]), ["1", "2"]);
  assert.deepEqual(ids([{ path: "response:value[].owner.name", equals: "Ann" }]), ["1"]);
  assert.deepEqual(ids([{ path: "response:value[].labels", equals: "b" }]), ["1"]);
  assert.deepEqual(ids([{ path: "response:value[].tags[].displayName", equals: "Finance" }, { path: "response:value[].owner.name", equals: "ann" }]), []);
  assert.deepEqual(ids([], "other", ["response:value[].tags[].displayName"]), ["1"]);
});

test("one value meets an exact value, or holds a text in any case, and a value that is not a scalar holds none", () => {
  for (const [value, condition, met] of [
    ["East", { equals: "East" }, true], ["East", { equals: "east" }, false], [5, { equals: 5 }, true], ["5", { equals: 5 }, false], [null, { equals: null }, true],
    ["North East", { contains: "EAST" }, true], [1250, { contains: "25" }, true], [true, { contains: "RU" }, true], [null, { contains: "null" }, false], [["East"], { contains: "East" }, false], ["West", { contains: "East" }, false],
  ]) assert.equal(valueMeets(value, condition), met, JSON.stringify([value, condition]));
});

test("the shared walker reads through any number of array levels and spreads a final array", () => {
  const record = { subscriptions: [{ users: [{ id: "a" }, { id: "b" }] }, { users: [] }, {}, { users: [{ id: "c" }] }], list: [1, 2] };
  assert.deepEqual(valuesAt(record, ["subscriptions[]", "users[]", "id"]), ["a", "b", "c"]);
  assert.deepEqual(valuesAt(record, ["list"]), [1, 2]);
  assert.deepEqual(valuesAt(record, ["missing[]", "id"]), []);
  assert.deepEqual(valuesAt(record, ["missing"]), [undefined]);
});

test("the shared matcher groups tests by their first array so that one element meets every test of its group", () => {
  const is = (expected) => (value) => value === expected;
  const record = { users: [{ name: "ann", role: "Viewer" }, { name: "bob", role: "Owner" }], admins: ["x"], owner: { name: "ann" } };
  assert.equal(allMet(record, [{ parts: ["users[]", "name"], test: is("ann") }, { parts: ["users[]", "role"], test: is("Owner") }]), false);
  assert.equal(allMet(record, [{ parts: ["users[]", "name"], test: is("bob") }, { parts: ["users[]", "role"], test: is("Owner") }]), true);
  assert.equal(allMet(record, [{ parts: ["admins[]"], test: is("x") }, { parts: ["owner", "name"], test: is("ann") }]), true);
  assert.equal(allMet(record, [{ parts: ["missing[]", "name"], test: () => true }]), false);
  assert.equal(allMet(record, []), true);
});
