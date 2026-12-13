import assert from "node:assert/strict";
import test from "node:test";
import { digestHex, interleave, loadGaps, loadKin, loadValueSources, slotKeyOf, sourcesConfig, valueSourceView } from "@spotultra/server-core";
import { mapAllowedValue } from "../dist/src/planning/index.js";
import { documentOf, operationIds, rulesDocument, shape } from "./fixtures/chains/catalog.mjs";

const layout = sourcesConfig.layout;
const rulesPath = layout.rules_file;
const operations = operationIds.map((id) => ({ id, plane: documentOf(id).plane, reference_id: id.split("/")[1] }));

function documentPath(id) {
  return `${id}/${layout.operation_document}`;
}

function reader({ rules = rulesDocument(), documents = {}, missing = [] } = {}) {
  return async (path) => {
    if (missing.includes(path)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    if (path === rulesPath) return typeof rules === "string" ? rules : JSON.stringify(rules);
    const id = operationIds.find((candidate) => documentPath(candidate) === path);
    if (id === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return JSON.stringify(documents[id] ?? documentOf(id));
  };
}

test("a corpus that publishes valid value sources is available and every fixture operation loads", async () => {
  const layer = await loadValueSources(reader(), operations);
  assert.equal(layer.status, "available");
  assert.equal(layer.failures.length, 0);
  for (const id of operationIds) assert.equal(layer.operation(id).document.spotultra_id, id.split("/")[1]);
  const view = valueSourceView(layer, "fabric/3");
  assert.equal(view.status, "available");
  assert.equal(view.members.length, 3);
});

test("a value-source file that gives one input address two members is refused for that operation only, naming the address", async () => {
  const document = documentOf("fabric/3");
  const [first] = document.members;
  const layer = await loadValueSources(reader({ documents: { "fabric/3": { ...document, members: [...document.members, { ...first }] } } }), operations);
  assert.deepEqual(layer.failures.map((failure) => failure.id), ["fabric/3"]);
  assert.equal(layer.failures[0].problem, interleave(sourcesConfig.errors.operation.shape, [interleave(sourcesConfig.errors.violations.repeated_entry, [first.member, "$.members"])]));
  assert.equal(valueSourceView(layer, "fabric/3").status, "unavailable");
  for (const id of operationIds.filter((entry) => entry !== "fabric/3")) assert.equal(layer.operation(id).document.spotultra_id, id.split("/")[1]);
});

test("a corpus without the rules file reports value sources unavailable and names the file", async () => {
  const layer = await loadValueSources(reader({ missing: [rulesPath] }), operations);
  assert.equal(layer.status, "unavailable");
  assert.equal(layer.code, "value_sources_unavailable");
  assert.match(layer.reason, /value-source-rules\.json/u);
  assert.deepEqual(valueSourceView(layer, "fabric/3"), { status: "unavailable", code: layer.code, reason: layer.reason });
});

test("a rules file with an unknown key or unreadable JSON is unavailable", async () => {
  const extra = await loadValueSources(reader({ rules: { ...rulesDocument(), new_section: ["x"] } }), operations);
  assert.equal(extra.status, "unavailable");
  assert.match(extra.reason, /unknown key new_section at \$/u);
  const broken = await loadValueSources(reader({ rules: "{" }), operations);
  assert.equal(broken.status, "unavailable");
  assert.match(broken.reason, /not valid JSON/u);
});

test("a shape change in one operation degrades the layer, names the path and leaves the others available", async () => {
  const document = structuredClone(documentOf("fabric/3"));
  document.members[2].many.new_key = 1;
  const kind = structuredClone(documentOf("fabric/2"));
  kind.lists[0].paging.by = "cursor";
  const layer = await loadValueSources(reader({ documents: { "fabric/3": document, "fabric/2": kind }, missing: [documentPath("fabric/4")] }), operations);
  assert.equal(layer.status, "degraded");
  const problems = Object.fromEntries(layer.failures.map((failure) => [failure.id, failure.problem]));
  assert.match(problems["fabric/3"], /unknown key new_key at \$\.members\[2\]\.many/u);
  assert.match(problems["fabric/2"], /unknown value "cursor" at \$\.lists\[0\]\.paging\.by/u);
  assert.match(problems["fabric/4"], /missing/u);
  assert.equal(layer.operation("fabric/1").document.spotultra_id, "1");
  assert.equal(valueSourceView(layer, "fabric/3").status, "unavailable");
});

test("an unknown kind, a missing required key and a mismatched identity are each refused", async () => {
  const unknownKind = structuredClone(documentOf("power-bi/10"));
  unknownKind.members[2].kind = "people";
  const missingKey = structuredClone(documentOf("fabric/1"));
  delete missingKey.lists[0].show;
  const otherOperation = { ...documentOf("fabric/20"), spotultra_id: "999" };
  const layer = await loadValueSources(reader({ documents: { "power-bi/10": unknownKind, "fabric/1": missingKey, "fabric/20": otherOperation } }), operations);
  const problems = Object.fromEntries(layer.failures.map((failure) => [failure.id, failure.problem]));
  assert.match(problems["power-bi/10"], /unknown value "people" at \$\.members\[2\]\.kind/u);
  assert.match(problems["fabric/1"], /missing key show at \$\.lists\[0\]/u);
  assert.match(problems["fabric/20"], /different operation/u);
});

test("the shape vocabulary in config matches the kinds the fixture uses", () => {
  assert.deepEqual(shape.vocabularies.kind, ["identity", "fixed_values", "person", "same_record", "option", "runtime", "gap", "from_inputs"]);
});

test("value-source members map onto slot keys by section and longest prefix", () => {
  const keys = new Set(["path:workspaceId", "body:items", "body:target", "body:autoScale.enabled"]);
  assert.equal(slotKeyOf("path_parameters:workspaceId", keys), "path:workspaceId");
  assert.equal(slotKeyOf("body:items[].id", keys), "body:items");
  assert.equal(slotKeyOf("body:target.oneLake.workspaceId", keys), "body:target");
  assert.equal(slotKeyOf("body:autoScale.enabled", keys), "body:autoScale.enabled");
  assert.equal(slotKeyOf("body:missing", keys), undefined);
  assert.equal(slotKeyOf("response:value[].id", keys), undefined);
});

test("a person's word maps to an allowed value by the rules' steps and never by picking", () => {
  const allowed = ["DataPipeline", "Lakehouse", "Report", "SemanticModel", "GraphModel", "MLModel", "AzureDevOps"];
  assert.equal(mapAllowedValue("report", allowed), "Report");
  assert.equal(mapAllowedValue("Azure DevOps", allowed), "AzureDevOps");
  assert.equal(mapAllowedValue("data pipeline", allowed), "DataPipeline");
  assert.equal(mapAllowedValue("pipeline", allowed), "DataPipeline");
  assert.equal(mapAllowedValue("model", allowed), undefined);
  assert.equal(mapAllowedValue("reports", allowed), undefined);
  assert.equal(mapAllowedValue("Test", [0, 1, 2], { 0: ["Development"], 1: ["Test"], 2: ["Production"] }), 1);
  assert.equal(mapAllowedValue(true, [false, true]), true);
});

test("date and number conditions load, and one that carries a filter is refused for that operation only", async () => {
  const loaded = await loadValueSources(reader({}), operations);
  assert.equal(loaded.status, "available");
  const compares = loaded.operation("fabric/70").document.lists[0].conditions.map((condition) => condition.compare);
  assert.ok(compares.includes("date") && compares.includes("number"));
  const filtered = structuredClone(documentOf("fabric/70"));
  filtered.lists[0].conditions.find((condition) => condition.compare === "date").filter = { input: "query_parameters:since" };
  const unknown = structuredClone(documentOf("fabric/2"));
  unknown.lists[0].conditions[1].compare = "range";
  const layer = await loadValueSources(reader({ documents: { "fabric/70": filtered, "fabric/2": unknown } }), operations);
  assert.equal(layer.status, "degraded");
  const problems = Object.fromEntries(layer.failures.map((failure) => [failure.id, failure.problem]));
  assert.match(problems["fabric/70"], /unknown key filter/u);
  assert.match(problems["fabric/2"], /unknown value "range"/u);
  assert.equal(layer.operation("fabric/1").document.spotultra_id, "1");
});

test("a child-list condition loads, and one without its child list or with a value of its own is refused for that operation only", async () => {
  const loaded = await loadValueSources(reader({}), operations);
  assert.equal(loaded.status, "available");
  const child = loaded.operation("power-bi/160").document.lists[0].conditions.find((condition) => condition.compare === "child_list");
  assert.equal(child.child.operation, "power-bi/183");
  const bare = structuredClone(documentOf("power-bi/160"));
  delete bare.lists[0].conditions.find((condition) => condition.compare === "child_list").child;
  const unbound = structuredClone(documentOf("power-bi/160"));
  unbound.lists[0].conditions.find((condition) => condition.compare === "child_list").child.context = [{ input: "path_parameters:datasetId", when_absent: "resolve-independently" }];
  const first = await loadValueSources(reader({ documents: { "power-bi/160": bare } }), operations);
  assert.equal(first.status, "degraded");
  assert.match(first.failures.find((failure) => failure.id === "power-bi/160").problem, /child/u);
  const second = await loadValueSources(reader({ documents: { "power-bi/160": unbound } }), operations);
  assert.equal(second.status, "degraded");
  assert.deepEqual(second.failures.map((failure) => failure.id), ["power-bi/160"]);
  assert.equal(second.operation("power-bi/183").document.spotultra_id, "183");
});

test("comparison, ordering and coverage metadata load through the maintained source shape", async () => {
  const parent = structuredClone(documentOf("power-bi/160"));
  const relationship = parent.lists[0].conditions.find((condition) => condition.child?.operation === "power-bi/183").child;
  relationship.ordering = { member: "response:value[].startTime", basis: "fixture source contract", newest_first: true, tie_breaker: "response:value[].requestId", tie_direction: "descending" };
  relationship.coverage = { complete: false, complete_below: 100, basis: "retained history", retained_from: "response:value[].startTime" };
  const history = structuredClone(documentOf("power-bi/183"));
  history.lists[0].conditions.find((condition) => condition.member.endsWith(".startTime")).comparison = { quantity: "time", unit: "UTC instant", semantics: "timestamp", precision: "instant" };
  const layer = await loadValueSources(reader({ documents: { "power-bi/160": parent, "power-bi/183": history } }), operations);
  assert.equal(layer.status, "available", JSON.stringify(layer.failures));
  assert.deepEqual(layer.operation("power-bi/160").document.lists[0].conditions[2].child.ordering, relationship.ordering);
});

test("a list entry may state its key, name and match_on, a key of several members and a null key and name included, and a malformed one is refused for that operation only", async () => {
  const single = structuredClone(documentOf("power-bi/160"));
  Object.assign(single.lists[0], { key: ["response:value[].id"], name: "response:value[].name", match_on: ["response:value[].name"] });
  const several = structuredClone(documentOf("fabric/11"));
  Object.assign(several.lists[0], { key: ["response:value[].path", "response:value[].properties.name"], name: null, match_on: [] });
  const none = structuredClone(documentOf("power-bi/183"));
  Object.assign(none.lists[0], { key: null, name: null, match_on: [] });
  const empty = structuredClone(documentOf("power-bi/186"));
  empty.lists[0].key = [];
  const repeated = structuredClone(documentOf("fabric/70"));
  repeated.lists[0].key = ["response:value[].id", "response:value[].id"];
  const identity = structuredClone(documentOf("fabric/2"));
  identity.lists[0].identity = "response:value[].id";
  const layer = await loadValueSources(reader({ documents: { "power-bi/160": single, "fabric/11": several, "power-bi/183": none, "power-bi/186": empty, "fabric/70": repeated, "fabric/2": identity } }), operations);
  assert.equal(layer.status, "degraded");
  const problems = Object.fromEntries(layer.failures.map((failure) => [failure.id, failure.problem]));
  assert.deepEqual(Object.keys(problems).sort(), ["fabric/2", "fabric/70", "power-bi/186"]);
  assert.match(problems["power-bi/186"], /\$\.lists\[0\]\.key/u);
  assert.match(problems["fabric/70"], /\$\.lists\[0\]\.key\[1\]/u);
  assert.match(problems["fabric/2"], /unknown key identity at \$\.lists\[0\]/u);
  for (const [id, document] of [["power-bi/160", single], ["fabric/11", several], ["power-bi/183", none]]) {
    const list = layer.operation(id).document.lists[0];
    assert.deepEqual([list.key, list.name, list.match_on], [document.lists[0].key, document.lists[0].name, document.lists[0].match_on], id);
  }
});


test("source acquisition keeps configured read bounds and hashes the original text for every loader", async () => {
  const documents = new Map([
    [rulesPath, rulesDocument()],
    [layout.gaps_file, { document: "capability-gaps", gaps: [] }],
    [layout.kin_file, { document: "in-kind-lists", groups: [] }],
    [documentPath(operations[0].id), documentOf(operations[0].id)],
  ].map(([file, document]) => [file, ` \n${JSON.stringify(document, null, 2)}\n`]));
  const reads = [];
  const read = async (file, maxBytes) => {
    reads.push([file, maxBytes]);
    assert.ok(documents.has(file), file);
    return documents.get(file);
  };
  const sources = await loadValueSources(read, [operations[0]]);
  const gaps = await loadGaps(read, []);
  const kin = await loadKin(read, [], sources);
  for (const layer of [sources, gaps, kin]) assert.equal(layer.status, "available", layer.reason);
  assert.deepEqual(reads, [rulesPath, documentPath(operations[0].id), layout.gaps_file, layout.kin_file].map((file) => [file, layout.file_max_bytes]));
  assert.equal(sources.rules_sha256, digestHex(documents.get(rulesPath)));
  assert.equal(sources.operation(operations[0].id).sha256, digestHex(documents.get(documentPath(operations[0].id))));
  assert.equal(gaps.sha256, digestHex(documents.get(layout.gaps_file)));
  assert.equal(kin.sha256, digestHex(documents.get(layout.kin_file)));
});

test("source loaders distinguish configured missing errors from unreadable files and JSON", async () => {
  const missing = Object.assign(new Error("missing"), { code: layout.missing_file_code });
  const cases = [missing, Object.assign(new Error("denied"), { code: "EACCES" }), { code: layout.missing_file_code }, "{"];
  const { errors } = sourcesConfig;
  for (const problem of cases) {
    const read = async () => { if (typeof problem === "string") return problem; throw problem; };
    const sources = await loadValueSources(read, operations);
    assert.equal(sources.status, "unavailable");
    assert.equal(sources.reason, interleave(problem === missing ? errors.unavailable.rules_missing : errors.unavailable.rules_unreadable, [rulesPath]));
    for (const [load, file, diagnostics] of [[loadGaps, layout.gaps_file, errors.gaps], [loadKin, layout.kin_file, errors.kin]]) {
      const layer = await load(read, [], sources);
      assert.equal(layer.status, problem === missing ? "absent" : "unavailable");
      assert.equal(layer.reason, problem === missing ? undefined : interleave(diagnostics.unreadable, [file]));
    }
    const layer = await loadValueSources(async (file) => file === rulesPath ? JSON.stringify(rulesDocument()) : read(), [operations[0]]);
    assert.equal(layer.status, "degraded");
    assert.equal(layer.failures[0].problem, interleave(problem === missing ? errors.operation.missing : errors.operation.unreadable, [documentPath(operations[0].id)]));
  }
});
