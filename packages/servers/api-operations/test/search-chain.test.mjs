import assert from "node:assert/strict";
import test from "node:test";
import { operationChain } from "../dist/src/planning/chain.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { apiOperationsServer } from "../dist/src/index.js";
import { sharedRuntime } from "./support/corpus.mjs";

const signal = new AbortController().signal;
const enabled = async (operation) => operation !== "fabric/4";

const entry = (id, operation, marks = {}) => ({ id, operation, method: "GET", path: `/v1/${id}`, ...marks });
const identity = (member, operation, required = true) => ({ member, required, kind: "identity", source: { operation, collection: "c", scope: "tenant", records: "response:value", identity: "response:value[].id", name: null, match_on: [], paging: { by: "none" } }, basis: "b", ...(required ? {} : { if_omitted: { documented: false, basis: "b" } }) });
const handle = (member, producer, required = true) => ({ member, required, kind: "runtime", source: { handled_by: "h", produced_by: producer, returns: "response:id" }, basis: "b" });

function layer(documents) {
  return { status: "available", failures: [], operation: (id) => documents[id] === undefined ? undefined : { id, file: `${id}/f.json`, sha256: "", document: { members: documents[id] } } };
}

const entries = [
  entry("fabric/1", "Things_Act"), entry("fabric/2", "Parents_List"), entry("fabric/3", "Roots_List"),
  entry("fabric/4", "Extras_List"), entry("fabric/5", "Old_List", { retired: { replaced_by: [] } }), entry("fabric/6", "Fading_List", { deprecated: { retires_on: null } }),
  entry("fabric/7", "Things_GetState"), entry("fabric/8", "Things_GetStateOld", { deprecated: { retires_on: null } }), entry("fabric/9", "Things_Peek"),
  entry("fabric/10", "Lonely_Get"),
];
const sources = layer({
  "fabric/1": [identity("path_parameters:parentId", "fabric/2"), identity("query:extra", "fabric/4", false), identity("path_parameters:oldId", "fabric/5"), identity("path_parameters:fadingId", "fabric/6"), identity("path_parameters:selfId", "fabric/1")],
  "fabric/2": [identity("path_parameters:rootId", "fabric/3")],
  "fabric/3": [identity("path_parameters:thingId", "fabric/1"), identity("path_parameters:parentId", "fabric/2")],
  "fabric/7": [identity("path_parameters:parentId", "fabric/2"), handle("path_parameters:jobId", "fabric/1")],
  "fabric/8": [handle("path_parameters:jobId", "fabric/1")],
  "fabric/10": [{ member: "body:name", required: true, kind: "person", basis: "b" }, { member: "body:path", required: false, kind: "person", basis: "b", if_omitted: { documented: false, basis: "b" }, lookup: { source: identity("x", "fabric/4").source } }],
  "fabric/9": [handle("path_parameters:jobId", "fabric/1", false), { member: "body:path", required: false, kind: "person", basis: "b", if_omitted: { documented: false, basis: "b" }, lookup: { source: identity("x", "fabric/2").source } }],
});

test("a chain follows required identity inputs to the operations that supply them, through a cycle, and names whose input each supplies", async () => {
  assert.deepEqual((await operationChain(sources, entries, "fabric/1", enabled)).sources, [
    { id: "fabric/2", operation: "Parents_List", method: "GET", path: "/v1/fabric/2", input: "path_parameters:parentId" },
    { id: "fabric/3", operation: "Roots_List", method: "GET", path: "/v1/fabric/3", input: "path_parameters:rootId", for: "fabric/2" },
  ]);
  assert.deepEqual((await operationChain(sources, entries, "fabric/3", enabled)).sources, [
    { id: "fabric/1", operation: "Things_Act", method: "GET", path: "/v1/fabric/1", input: "path_parameters:thingId" },
    { id: "fabric/2", operation: "Parents_List", method: "GET", path: "/v1/fabric/2", input: "path_parameters:parentId" },
  ]);
});

test("a chain leaves out optional inputs, retired and deprecated sources, and the operation itself", async () => {
  const named = (await operationChain(sources, entries, "fabric/1", enabled)).sources.map((link) => link.id);
  for (const left of ["fabric/1", "fabric/4", "fabric/5", "fabric/6"]) assert.equal(named.includes(left), false, left);
});

test("the operations that require a handle an operation produces follow it, without deprecated or optional takers", async () => {
  assert.deepEqual((await operationChain(sources, entries, "fabric/1", enabled)).produced_for, [{ id: "fabric/7", operation: "Things_GetState", method: "GET", path: "/v1/fabric/7", input: "path_parameters:jobId" }]);
  assert.equal((await operationChain(sources, entries, "fabric/7", enabled)).produced_for, undefined);
});

test("an input a person may name from a list is marked by name, with no source detail, and only while its list can be read", async () => {
  assert.deepEqual((await operationChain(sources, entries, "fabric/9", enabled)).by_name, ["body:path"]);
  assert.equal((await operationChain(sources, entries, "fabric/1", enabled)).by_name, undefined);
});

test("an operation with no links, or without a value-source file, carries no chain fields", async () => {
  assert.deepEqual((await operationChain(sources, entries, "fabric/10", enabled)), {});
  assert.deepEqual((await operationChain(sources, entries, "fabric/5", enabled)), {});
});

test("across the real corpus, a search hit carries the operations its inputs are read from and those that take its handle, and the items are unchanged otherwise", async () => {
  const api = await sharedRuntime();
  const chain = async (request, id) => {
    const found = await operationHandlers.operation_search(api, { ...request, full: true }, signal);
    const item = found.items.find((candidate) => candidate.id === id);
    assert.ok(item, id);
    return item;
  };
  const exported = await chain({ method: "POST", path: "/v1.0/myorg/groups/{}/reports/{}/ExportTo" }, "power-bi/207");
  assert.deepEqual(exported.sources.map((link) => link.id), ["power-bi/132", "power-bi/198"]);
  assert.deepEqual(exported.produced_for.map((link) => link.id), ["power-bi/212", "power-bi/213"]);
  assert.equal(exported.sources[0].operation, "Groups_GetGroups");
  const refreshed = await chain({ method: "POST", path: "/v1.0/myorg/groups/{}/datasets/{}/refreshes" }, "power-bi/184");
  assert.deepEqual(refreshed.sources.map((link) => link.id), ["power-bi/132", "power-bi/160"]);
  const groups = await chain({ method: "GET", path: "/v1.0/myorg/groups" }, "power-bi/132");
  assert.equal(Object.hasOwn(groups, "sources"), false);
  const plain = await api.catalog.search(undefined, 0, 20, { domain: "reports" });
  const shown = await operationHandlers.operation_search(api, { domain: "reports", limit: 20 }, signal);
  assert.deepEqual(shown.items.map(({ sources: _s, produced_for: _p, ...rest }) => rest), plain.items);
});

test("a chain link carries the linked operation's method and path when the catalog has them", async () => {
  const routed = entries.map((item) => item.id === "fabric/2" ? { ...item, method: "GET", path: "/v1/parents" } : item);
  assert.deepEqual((await operationChain(sources, routed, "fabric/1", enabled)).sources[0], { id: "fabric/2", operation: "Parents_List", method: "GET", path: "/v1/parents", input: "path_parameters:parentId" });
});

test("a search whose value sources are unavailable says so with the layer's reason, carries no chains, and the compact reply keeps the notice", async () => {
  const items = [{ id: "fabric/1", operation: "Things_Act", method: "GET", path: "/v1/fabric/1" }];
  const catalog = { list: () => entries, search: async () => ({ dimensions: null, filters: {}, total: 1, offset: 0, items: structuredClone(items), next_offset: null }) };
  const reason = "The configured corpus has no value-source-rules.json file, so value sources are unavailable.";
  const unavailable = { status: "unavailable", reason, failures: [], operation: () => undefined };
  const found = await operationHandlers.operation_search({ catalog, sources: unavailable }, { method: "GET" }, signal);
  assert.equal(found.chains_unavailable, reason);
  assert.deepEqual(found.items, items);
  assert.equal(apiOperationsServer.compactSearch(found).chains_unavailable, reason);
  const unexplained = await operationHandlers.operation_search({ catalog, sources: { ...unavailable, reason: undefined } }, { method: "GET" }, signal);
  assert.equal(unexplained.chains_unavailable, null);
  const chained = await operationHandlers.operation_search({ catalog, sources }, { method: "GET" }, signal);
  assert.equal(Object.hasOwn(chained, "chains_unavailable"), false);
  assert.deepEqual(chained.items[0].sources.map((link) => link.id), ["fabric/2", "fabric/3"]);
});

