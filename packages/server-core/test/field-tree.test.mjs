import assert from "node:assert/strict";
import test from "node:test";
import { fieldTree, returnedFields } from "../dist/src/index.js";

test("a field tree names each parent once, keeps the order of its fields and drops a repeated path", () => {
  assert.deepEqual(fieldTree(["id", "value[].name", "value[].owner.id", "value[].owner.mail", "value[].name", "state"]), [
    "id", "state", { "value[]": ["name", { owner: ["id", "mail"] }] },
  ]);
});

test("a name that is both a field and a parent is kept as both", () => {
  assert.deepEqual(fieldTree(["owner", "owner.id"]), ["owner", { owner: ["id"] }]);
});

test("a parent may have the name of a built-in object member", () => {
  assert.equal(JSON.stringify(fieldTree(["__proto__.id", "constructor.id"])), '[{"__proto__":["id"],"constructor":["id"]}]');
});

test("returned fields are given without the response prefix, and not at all when there are none", () => {
  assert.deepEqual(returnedFields(["response:value[].id", "response:count"]), { returns: ["count", { "value[]": ["id"] }] });
  assert.deepEqual(returnedFields([]), {});
});
