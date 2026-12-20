import assert from "node:assert/strict";
import test from "node:test";
import { shownRecords } from "../dist/src/runs/match.js";

const records = "response:value[]";
const member = (name) => `${records}.${name}`;
const source = { operation: "x/1", collection: "/things", scope: "tenant", records, identity: member("id"), name: member("displayName"), match_on: [member("displayName"), member("webUrl"), member("embedUrl"), member("type"), member("folder")], paging: { by: "none" } };
const twin = (id, extra) => ({ id, displayName: "Twin", webUrl: `https://app.example/things/${id}`, embedUrl: `https://app.example/embed?thing=${id}&config=abc`, ...extra });
const shown = (group) => shownRecords(undefined, source, group, group.map((record) => record.displayName), []).map((entry) => entry.show);

test("records that share a name are told apart by the fields that differ, except a field that differs only by holding the record's own ID", () => {
  assert.deepEqual(shown([twin("a1b2", { type: "Lakehouse" }), twin("c3d4", { type: "SemanticModel" })]), [{ type: "Lakehouse" }, { type: "SemanticModel" }]);
  assert.deepEqual(shown([twin("a1b2", { type: "Lakehouse" }), twin("c3d4", { type: "Lakehouse" })]), [{}, {}]);
});

test("a field that holds the record's ID and also differs otherwise is still shown, as is one that holds no ID", () => {
  const moved = [twin("a1b2"), { ...twin("c3d4"), webUrl: "https://other.example/things/c3d4" }];
  assert.deepEqual(shown(moved), [{ webUrl: "https://app.example/things/a1b2" }, { webUrl: "https://other.example/things/c3d4" }]);
  assert.deepEqual(shown([twin("a1b2", { folder: "North" }), twin("c3d4", { folder: "South" })]), [{ folder: "North" }, { folder: "South" }]);
});

test("records with different names show no field for being told apart", () => {
  assert.deepEqual(shown([twin("a1b2"), { ...twin("c3d4"), displayName: "Other" }]), [{}, {}]);
});
