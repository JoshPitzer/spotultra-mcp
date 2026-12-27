import assert from "node:assert/strict";
import test from "node:test";
import { loadOperationCorpus, shared } from "@spotultra/server-core";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { loadResponsePolicy } from "../dist/src/operations/response-policy.js";
import { corpusRoot } from "./support/corpus.mjs";
import { errors } from "./support/config.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog, []);
const invalid = { code: errors.response_policy_invalid.code };

function fixture(id, change) {
  const resolved = new Map(checked.resolved);
  const entry = structuredClone(resolved.get(id));
  change(entry.contract, entry.enums);
  resolved.set(id, entry);
  return { ...checked, resolved };
}

function withSource(id, change) {
  const entry = structuredClone(corpus.sources.operation(id));
  change(entry.document.lists[0]);
  return { ...corpus, sources: { ...corpus.sources, operation: key => key === id ? entry : corpus.sources.operation(key) } };
}

test("each CLI list resolves its own collection, shared keys and capacity projections", async () => {
  const policy = await loadResponsePolicy(corpus, checked);
  assert.deepEqual(policy.personal, { member: "type", value: "Personal" });
  assert.deepEqual(policy.workspace, { id: "id", name: "displayName" });
  assert.equal(policy.connectionId, "id");
  assert.deepEqual(policy.capacity.attributes.map(({ key, source }) => [key, source]), [["sku","sku"], ["region","region"], ["state","state"]]);
  for (const id of ["fabric/1","fabric/106","fabric/15","fabric/353","fabric/367","power-bi/101","power-bi/174","power-bi/110","power-bi/183"]) {
    assert.equal(policy.collection(id), "value");
  }
  assert.equal(policy.collection("fabric/113"), undefined);
  assert.ok(Object.isFrozen(policy.workspace) && Object.isFrozen(policy.capacity.attributes));
});

test("a different response path is resolved for the affected runtime and operation only", async () => {
  const id = "power-bi/101";
  const changed = fixture(id, contract => { contract.responseVariants[0].root.members.find(m => m.name === "value").name = "records"; });
  const alternate = withSource(id, list => { list.records = "response:records[]"; });
  const policy = await loadResponsePolicy(alternate, changed);
  assert.equal(policy.collection(id), "records");
  assert.equal(policy.collection("power-bi/174"), "value");
  assert.equal((await loadResponsePolicy(corpus, checked)).collection(id), "value");
});

test("the reader rejects classification, identity, projection and collection drift", async () => {
  for (const [id, change] of [
    ["fabric/113", c => { c.sourceDocument.workspace.personal.value = "Other"; }],
    ["fabric/113", c => { c.sourceDocument.workspace.personal.member = "id"; }],
    ["fabric/107", c => { c.responseVariants[0].root.members.find(m => m.name === "type").enum_ref = 1; }],
    ["fabric/1", c => { c.responseVariants[0].pagination.collectionPath = "other"; }],
    ["fabric/353", c => { c.responseVariants[0].root.members[0].items.members.find(m => m.name === "id").format = "date"; }],
    ["fabric/106", c => { c.responseVariants[0].root.members[0].items.members.find(m => m.name === "displayName").type = "integer"; }],
  ]) await assert.rejects(loadResponsePolicy(corpus, fixture(id, change)), invalid, id);
  for (const change of [
    list => { list.key = null; },
    list => { list.name = "response:other[].displayName"; },
    list => { list.records = "response:unknown[]"; },
  ]) await assert.rejects(loadResponsePolicy(withSource("fabric/106", change), checked), invalid);
  for (const capacity of [{}, { sku: "sku", region: "sku", state: "state" }, { sku: "sku", region: "region", state: "missing" }]) {
    const catalog = { ...corpus.catalog, readText: async file => {
      assert.equal(file, shared.corpus.cli_responses);
      return JSON.stringify({ capacity });
    } };
    await assert.rejects(loadResponsePolicy({ ...corpus, catalog }, checked), invalid);
  }
});
