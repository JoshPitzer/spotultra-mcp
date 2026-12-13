import assert from "node:assert/strict";
import test from "node:test";
import { lookupCandidates, sentIdentity } from "../dist/src/runs/match.js";

const source = { records: "response:tables[]", identity: "response:tables[].name", identity_part: { member: "response:tables[].storage_location", url_path_from: 2, url_scheme: "https" } };
const sending = (location) => sentIdentity(source, () => location);

test("an identity part sends the URL path from the stated segment on, decoded", () => {
  assert.equal(sending("https://onelake.dfs.fabric.microsoft.com/ws/item/Tables/dbo/Customer"), "Tables/dbo/Customer");
  assert.equal(sending("https://onelake.dfs.fabric.microsoft.com/ws/item/Tables/scratch"), "Tables/scratch");
  assert.equal(sending("https://onelake.dfs.fabric.microsoft.com/ws/item/Tables/dbo/Order%20Lines"), "Tables/dbo/Order Lines");
});

test("an identity part sends nothing for another scheme, too few segments, a value that is not a URL or a broken escape", () => {
  assert.equal(sending("abfss://ws@onelake.dfs.fabric.microsoft.com/item/Tables/dbo/Customer"), null);
  assert.equal(sending("https://onelake.dfs.fabric.microsoft.com/ws/item"), null);
  assert.equal(sending("Tables/dbo/Customer"), null);
  assert.equal(sending(undefined), null);
  assert.equal(sending(42), null);
  assert.equal(sending("https://onelake.dfs.fabric.microsoft.com/ws/item/Tables/%E0%A4%A"), null);
});

test("a source without an identity part sends its identity member as before", () => {
  assert.equal(sentIdentity({ identity: "response:tables[].name" }, () => "Customer"), "Customer");
});

test("an identity part is negative-safe, and a scheme the grammar would refuse matches nothing", () => {
  assert.equal(sentIdentity({ ...source, identity_part: { ...source.identity_part, url_path_from: -1 } }, () => "https://onelake.dfs.fabric.microsoft.com/ws/item/Tables/dbo/Customer"), null);
  assert.equal(sentIdentity({ ...source, identity_part: { ...source.identity_part, url_scheme: "HTTPS" } }, () => "https://onelake.dfs.fabric.microsoft.com/ws/item/Tables/dbo/Customer"), null);
});

test("a plain identity part sends the path from the stated segment on, as it is", () => {
  const plain = { identity: "response:paths[].name", identity_part: { member: "response:paths[].name", path_from: 1 } };
  assert.equal(sentIdentity(plain, () => "item-id/Files/landing/a%20b.csv"), "Files/landing/a%20b.csv");
  assert.equal(sentIdentity(plain, () => "item-id"), null);
  assert.equal(sentIdentity(plain, () => 42), null);
});

test("a match on the identity part member also takes a record whose sent value is the stated text, compared as names", () => {
  const files = { records: "response:paths[]", identity: "response:paths[].name", identity_part: { member: "response:paths[].name", path_from: 1 } };
  const records = [{ name: "item-id/Files/landing/Sales.csv" }, { name: "item-id/Files/other.csv" }];
  assert.deepEqual(lookupCandidates(records, files, { match: { "response:paths[].name": " files/landing/sales.csv " } }, new Map(), []), [records[0]]);
  assert.deepEqual(lookupCandidates(records, { ...source, identity_part: undefined }, { match: { "response:tables[].storage_location": "Tables/dbo/Customer" } }, new Map(), []), []);
});

test("a record picked by its sent identity is found again by that identity when the targets are checked again", () => {
  const records = [
    { name: "Customer", storage_location: "https://onelake.dfs.fabric.microsoft.com/ws/item/Tables/dbo/Customer" },
    { name: "Customer", storage_location: "https://onelake.dfs.fabric.microsoft.com/ws/item/Tables/sales/Customer" },
  ];
  const picked = sentIdentity(source, (member) => records[1][member.split(".").at(-1)]);
  assert.deepEqual(lookupCandidates(records, source, { id: String(picked) }, new Map(), []), [records[1]]);
  assert.deepEqual(lookupCandidates(records, source, { id: "Customer" }, new Map(), []), records);
});

test("an id names a composed record by its own identity or by the value composed from it", () => {
  const composed = { records: "response:value[]", identity: "response:value[].id", composed: { parts: ["response:value[].schema", "response:value[].name"], separator: "." } };
  const records = [{ id: "t-1", schema: "dbo", name: "customer" }, { id: "t-2", schema: "dbo", name: "orders" }];
  assert.deepEqual(lookupCandidates(records, composed, { id: "t-2" }, new Map(), []), [records[1]]);
  assert.deepEqual(lookupCandidates(records, composed, { id: "dbo.customer" }, new Map(), []), [records[0]]);
});
