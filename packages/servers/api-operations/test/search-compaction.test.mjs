import assert from "node:assert/strict";
import test from "node:test";
import { apiOperationsServer } from "../dist/src/index.js";

const compacted = (reply) => apiOperationsServer.compactSearch(structuredClone(reply));

const groupSource = { sources: [{ id: "power-bi/132", operation: "Groups_GetGroups", method: "GET", path: "/v1.0/myorg/groups", input: "path_parameters:groupId" }, { id: "power-bi/7", operation: "Tenants_GetTenant", method: "GET", path: "/v1.0/myorg/tenant", input: "path_parameters:tenantId", for: "power-bi/132" }] };
const exportFollows = { produced_for: [{ id: "power-bi/200", operation: "Reports_GetExportToFileStatusInGroup", method: "GET", path: "/v1.0/myorg/groups/{groupId}/reports/{reportId}/exports/{exportId}", input: "path_parameters:exportId" }] };
const groupPairs = [["power-bi/132", "path_parameters:groupId"], ["power-bi/7", "path_parameters:tenantId", "power-bi/132"]];
const exportPairs = [["power-bi/200", "path_parameters:exportId"]];
const fullDeprecated = {
  says: "Withheld deprecated operations.",
  operations: [
    {
      id: "power-bi/168", operation: "Datasets_GetGatewayDatasourcesInGroup", action: "get-bound-gateway-datasources", area: "dataset-gateways", method: "GET", path: "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/Default.GetBoundGatewayDatasources",
      deprecated: { retires_on: null, evidence: "Microsoft marks it deprecated.", replaced_by: [{ id: "power-bi/174", operation: "Datasets_GetDatasourcesInGroup", method: "GET", path: "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/datasources", description: "Lists the data sources of a dataset.", when: "for any dataset" }, { id: "power-bi/175", operation: "Datasets_GetDatasources", description: "Lists the data sources of a dataset by id." }], message: "power-bi/168 is deprecated. Use power-bi/174 instead." },
    },
    {
      id: "fabric/72", operation: "Things_ListWithdrawing", action: "list", area: "thing", method: "GET", path: "/v1/things/72",
      deprecated: { retires_on: "2027-03-31", evidence: "Microsoft will withdraw the feature.", no_replacement: { reason: "The feature is being withdrawn." }, message: "fabric/72 is deprecated. Nothing replaces it." },
    },
  ],
};
const slimDeprecated = {
  deprecated_matches: {
    says: "Withheld deprecated operations.",
    operations: {
      columns: ["id", "method", "path", "replaced_by"],
      rows: [
        ["power-bi/168", "GET", "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/Default.GetBoundGatewayDatasources", [{ id: "power-bi/174", when: "for any dataset" }, "power-bi/175"]],
        ["fabric/72", "GET", "/v1/things/72", null],
      ],
    },
  },
};
const betaSelector = { flag: "beta", value: "true" };
const itemColumns = ["id", "operation", "method", "path", "sources"];
const sharedGroupList = { source_lists: { 1: groupPairs } };
const replacementNames = { "power-bi/174": ["Datasets_GetDatasourcesInGroup", "GET", "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/datasources"], "power-bi/175": "Datasets_GetDatasources" };
const groupNames = (groupsOnPage) => ({ ...(groupsOnPage ? {} : { "power-bi/132": ["Groups_GetGroups", "GET", "/v1.0/myorg/groups"] }), "power-bi/7": ["Tenants_GetTenant", "GET", "/v1.0/myorg/tenant"] });
const exportNames = { "power-bi/200": ["Reports_GetExportToFileStatusInGroup", "GET", "/v1.0/myorg/groups/{groupId}/reports/{reportId}/exports/{exportId}"] };

const chained = (id, action, area, method, path, operation, chain) => ({
  id, action, area, method, path, operation,
  description: `${operation} in ${area}`,
  summary: `${action} ${area}`,
  ...chain,
  deprecated: { retires_on: null },
});

const fullItems = () => [
  chained("power-bi/198", "list", "reports", "GET", "/v1.0/myorg/groups/{groupId}/reports", "Reports_GetReportsInGroup", { ...groupSource, ...exportFollows }),
  chained("fabric/41", "list", "workspaces", "GET", "/v1/workspaces", "Workspaces_ListWorkspaces", { ...groupSource, ...exportFollows, selector: betaSelector }),
  chained("power-bi/132", "list", "groups", "GET", "/v1.0/myorg/groups", "Groups_GetGroups", {}),
];

const echoed = { action: "list", resource: "workspace", part: "whole", parent: null, scope: "tenant", selection: null, access: "user" };
const slim = ({ filters, offset, next_offset: next, ...reply }) => ({
  ...reply,
  ...(Object.keys(filters ?? {}).length ? { filters } : {}),
  ...(offset === 0 || offset === undefined ? {} : { offset }),
  ...(next === null || next === undefined ? {} : { next_offset: next }),
});
const fullReply = (items, page = {}) => ({
  dimensions: echoed,
  filters: {},
  total: 7,
  offset: 0,
  items,
  next_offset: 3,
  deprecated_matches: fullDeprecated,
  ...page,
});

test("the search compaction returns items as columns id, operation, method, path and sources with one row each, deprecated matches as a table too, links as id and input pairs, each distinct sources list, follower list, selector and linked operation once (with method and path when it isn't a row), and keeps everything else", () => {
  const expected = fullReply({
    columns: itemColumns,
    rows: [
      ["power-bi/198", "Reports_GetReportsInGroup", "GET", "/v1.0/myorg/groups/{groupId}/reports", 1],
      ["fabric/41", "Workspaces_ListWorkspaces", "GET", "/v1/workspaces", 1],
      ["power-bi/132", "Groups_GetGroups", "GET", "/v1.0/myorg/groups", null],
    ],
  }, { ...slimDeprecated, ...sharedGroupList, produced_for: { "power-bi/198": exportPairs, "fabric/41": exportPairs }, selectors: { "fabric/41": betaSelector }, linked_operations: { ...groupNames(true), ...exportNames, ...replacementNames } });
  assert.deepEqual(compacted(fullReply(fullItems())), slim(expected));
});

test("the search compaction of a filtered page applies the same item fields and keeps the page", () => {
  const page = { dimensions: echoed, filters: { method: "GET", path: "/v1.0/myorg" }, total: 9, offset: 3, limit: 2, next_offset: 5 };
  const expected = fullReply({
    columns: itemColumns,
    rows: [
      ["power-bi/198", "Reports_GetReportsInGroup", "GET", "/v1.0/myorg/groups/{groupId}/reports", 1],
      ["fabric/41", "Workspaces_ListWorkspaces", "GET", "/v1/workspaces", 1],
    ],
  }, { ...page, ...slimDeprecated, ...sharedGroupList, produced_for: { "power-bi/198": exportPairs, "fabric/41": exportPairs }, selectors: { "fabric/41": betaSelector }, linked_operations: { ...groupNames(false), ...exportNames, ...replacementNames } });
  assert.deepEqual(compacted(fullReply(fullItems().slice(0, 2), page)), slim(expected));
});

test("the search compaction returns a reply with no matches unchanged but for the empty filters, the default offset and the absent next page", () => {
  const empty = fullReply([], { total: 0, next_offset: null });
  delete empty.deprecated_matches;
  assert.deepEqual(compacted(empty), slim(empty));
  assert.deepEqual(Object.keys(compacted(empty)).sort(), ["dimensions", "items", "total"]);
});

test("the search compaction passes a reply without items through unchanged", () => {
  const noItems = { dimensions: echoed, text: "plain answer", total: 0 };
  assert.deepEqual(compacted(noItems), noItems);
});

test("the search compaction gives a missing item field null in its row, and leaves out a column no row has", () => {
  const expected = fullReply({ columns: ["id", "operation", "path"], rows: [["fabric/2", null, "/v1/two"], ["fabric/3", "Things_Get", null]] }, { ...slimDeprecated, linked_operations: replacementNames });
  assert.deepEqual(compacted(fullReply([{ id: "fabric/2", path: "/v1/two", description: "dropped" }, { id: "fabric/3", operation: "Things_Get" }])), slim(expected));
});

test("the search compaction keeps a list of items when some are not objects, and links that carry no name, omitting keys an item lacks", () => {
  const items = ["power-bi/1", null, { id: "fabric/2", action: "list", description: "dropped", sources: [{ id: "fabric/3", input: "path_parameters:unnamedId" }, "fabric/4", { id: "fabric/5", input: "path_parameters:otherId", note: "kept" }] }, chained("power-bi/198", "list", "reports", "GET", "/v1.0/myorg/groups/{groupId}/reports", "Reports_GetReportsInGroup", groupSource)];
  const expected = fullReply(
    ["power-bi/1", null, { id: "fabric/2", sources: 1 }, { id: "power-bi/198", operation: "Reports_GetReportsInGroup", method: "GET", path: "/v1.0/myorg/groups/{groupId}/reports", sources: 2 }],
    { ...slimDeprecated, source_lists: { 1: [["fabric/3", "path_parameters:unnamedId"], "fabric/4", { id: "fabric/5", input: "path_parameters:otherId", note: "kept" }], 2: groupPairs }, linked_operations: { ...groupNames(false), ...replacementNames } },
  );
  assert.deepEqual(compacted(fullReply(items)), slim(expected));
});

const retiredItems = [
  chained("power-bi/90", "list", "groups", "GET", "/v1.0/myorg/groupsold", "Groups_GetGroupsOld", { retired: { removed_on: "2026-01-31", evidence: "Microsoft removed it.", replaced_by: [{ id: "power-bi/132", operation: "Groups_GetGroups", method: "GET", path: "/v1.0/myorg/groups", description: "Lists workspaces." }, { id: "fabric/50", operation: "Workspaces_ListAll", method: "GET", path: "/v1/admin/workspaces", description: "Lists every workspace.", when: "as an administrator" }], message: "power-bi/90 was removed. Use power-bi/132 instead." } }),
  chained("fabric/60", "list", "things", "GET", "/v1/things", "Things_List", { retired: { removed_on: null, evidence: "Microsoft withdrew the feature.", no_replacement: { reason: "The feature is gone." }, message: "fabric/60 was removed. Nothing replaces it." } }),
];

test("the search compaction keeps a retired item's row and carries its marker keyed by row id, naming its replacements once in linked_operations", () => {
  const expected = fullReply({
    columns: itemColumns,
    rows: [
      ["power-bi/198", "Reports_GetReportsInGroup", "GET", "/v1.0/myorg/groups/{groupId}/reports", 1],
      ["fabric/41", "Workspaces_ListWorkspaces", "GET", "/v1/workspaces", 1],
      ["power-bi/132", "Groups_GetGroups", "GET", "/v1.0/myorg/groups", null],
      ["power-bi/90", "Groups_GetGroupsOld", "GET", "/v1.0/myorg/groupsold", null],
      ["fabric/60", "Things_List", "GET", "/v1/things", null],
    ],
  }, {
    ...slimDeprecated, ...sharedGroupList, produced_for: { "power-bi/198": exportPairs, "fabric/41": exportPairs }, selectors: { "fabric/41": betaSelector },
    retired: {
      "power-bi/90": { removed_on: "2026-01-31", evidence: "Microsoft removed it.", replaced_by: ["power-bi/132", { id: "fabric/50", when: "as an administrator" }], message: "power-bi/90 was removed. Use power-bi/132 instead." },
      "fabric/60": { removed_on: null, evidence: "Microsoft withdrew the feature.", no_replacement: { reason: "The feature is gone." }, message: "fabric/60 was removed. Nothing replaces it." },
    },
    linked_operations: { ...groupNames(true), ...exportNames, ...replacementNames, "fabric/50": ["Workspaces_ListAll", "GET", "/v1/admin/workspaces"] },
  });
  const found = compacted(fullReply([...fullItems(), ...retiredItems]));
  assert.deepEqual(found, slim(expected));
  assert.deepEqual(Object.keys(found).slice(-3), ["selectors", "retired", "linked_operations"]);
});


test("the search compaction gathers the by-name inputs of each item under one by_name map, only for items that have them", () => {
  const reply = { items: [{ id: "fabric/378", operation: "Shortcuts_Create", method: "POST", path: "/v1/shortcuts", by_name: ["body:target.oneLake.path"] }, { id: "fabric/1", operation: "Things_List", method: "GET", path: "/v1/things" }] };
  const result = compacted(reply);
  assert.deepEqual(result.by_name, { "fabric/378": ["body:target.oneLake.path"] });
  assert.deepEqual(result.items.columns, ["id", "operation", "method", "path"]);
  assert.equal(compacted({ items: [{ id: "fabric/1", operation: "Things_List", method: "GET", path: "/v1/things" }] }).by_name, undefined);
});

test("the search compaction names in linked_operations only operations that are not rows, and compacting twice changes nothing", () => {
  const found = compacted(fullReply(fullItems()));
  assert.equal(Object.hasOwn(found.linked_operations, "power-bi/132"), false);
  assert.deepEqual(compacted(found), found);
});
