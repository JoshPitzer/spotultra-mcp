import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { loadOperationCorpus, shared } from "@spotultra/server-core";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { loadQueryPolicy } from "../dist/src/operations/query-policy.js";
import { bodyOf, corpusRoot, dataFolder, errors, guid, json, project, projectAnswers, readJson, server, tenant } from "./support/harness.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog);
const original = await readJson(join(corpusRoot, shared.corpus.cli_queries));
const invalid = { code: errors.query_policy_invalid.code };

function fixture(data) {
  return { ...corpus, catalog: { ...corpus.catalog, async readText(file) {
    assert.equal(file, shared.corpus.cli_queries);
    if (data === undefined) throw Object.assign(new Error("absent"), { code: "ENOENT" });
    return JSON.stringify(data);
  } } };
}

test("the model query reader binds immutable reviewed templates and per-runtime serializer defaults", async () => {
  const policy = await loadQueryPolicy(corpus, checked);
  assert.ok(Object.isFrozen(policy) && Object.isFrozen(policy.shape));
  assert.deepEqual(policy.shape, original.shape);
  assert.equal(policy.include_nulls, true);
  assert.equal((await loadQueryPolicy(fixture({ ...original, include_nulls: false }), checked)).include_nulls, false);
  assert.equal(policy.include_nulls, true);
});

test("a corpus cannot substitute a DAX statement, a projection label or an answer filename", async () => {
  for (const change of [
    d => { d.shape.tables += " EVALUATE Sales"; },
    d => { d.shape.measures = d.shape.columns; },
    d => { d.shape.columns = d.shape.columns.replace("Description", "OtherName"); },
    d => { delete d.shape.relationships; },
    d => { d.shape["../tables"] = d.shape.tables; },
    d => { d.include_nulls = 1; }, d => { d.allow_override = true; },
  ]) {
    const data = structuredClone(original);
    change(data);
    await assert.rejects(loadQueryPolicy(fixture(data), checked), invalid, String(change));
  }
  await assert.rejects(loadQueryPolicy(fixture(undefined), checked), invalid);
});

test("drift in either query contract stops startup", async () => {
  for (const { id } of Object.values(checked.operations.execute_queries)) {
    for (const change of [
      c => { delete c.effect; },
      c => { c.body.members.find(m => m.type === "array").items.members[0].name = "other"; },
      c => { c.body.members.find(m => m.type === "boolean").type = "string"; },
      c => { c.responseVariants[0].root.members.find(m => m.type === "array").name = "other"; },
      c => { c.responseVariants[0].root.members.find(m => m.type === "array").items.members = []; },
    ]) {
      const resolved = new Map(checked.resolved);
      const entry = resolved.get(id);
      const contract = structuredClone(entry.contract);
      change(contract);
      resolved.set(id, { ...entry, contract });
      await assert.rejects(loadQueryPolicy(corpus, { ...checked, resolved }), invalid, String(change));
    }
  }
});

for (const [kind, id] of [["Workspace", "power-bi/177"], ["Personal", "power-bi/104"]]) {
  test("read_model_shape sends and files only the four reviewed projections for " + kind, async t => {
    const workspace = guid(10), item = guid(20), subject = project();
    const fake = tenant({
      "fabric/113": () => json(bodyOf("fabric/113", 200, { id: workspace, displayName: "Sales", type: kind })),
      [id]: () => json({ results: [{ tables: [{ rows: [{ "[Name]": "Example" }] }] }] }),
    });
    const data = await dataFolder(t);
    const { call, settle } = await server(t, fake, data);
    const args = { subject, workspace, item, step: 1 };
    const result = await settle(await call("read_model_shape", args), args);
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.deepEqual(fake.of(id).map(request => request.body), Object.values(original.shape).map(query =>
      ({ queries: [{ query }], serializerSettings: { includeNulls: true } })));
    for (const name of Object.keys(original.shape)) {
      const file = await readJson(join(projectAnswers(data, subject), item, "queries", "shape", name + ".json"));
      assert.deepEqual(file.answer, [{ Name: "Example" }]);
    }
  });
}
