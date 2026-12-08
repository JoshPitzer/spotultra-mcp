import { createHash } from "node:crypto";
import { parentReaders } from "../../dist/src/planning/index.js";
import { sourcesConfig } from "@spotultra/server-core";

export const shape = sourcesConfig.shape;
export const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
export const otherContext = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "someone-else" };

const continuation = { by: "continuation", uri: "response:continuationUri", token: "response:continuationToken", token_query_parameter: "continuationToken" };
const offset = { by: "offset", top: "query_parameters:$top", skip: "query_parameters:$skip", page_size: 2 };

function source(operation, collection, extra = {}) {
  return { operation, collection, scope: "caller", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName", match_on: ["response:value[].displayName"], paging: { by: "none" }, ...extra };
}

export const sources = {
  workspaces: source("fabric/1", "/v1/workspaces", { paging: continuation }),
  folders: source("fabric/4", "/v1/workspaces/{workspaceId}/folders", { context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }] }),
  groups: source("power-bi/13", "/v1.0/myorg/groups", { name: "response:value[].name", match_on: ["response:value[].name"], paging: offset }),
};
sources.items = source("fabric/2", "/v1/workspaces/{workspaceId}/items", {
  select_by: [{ member: "response:value[].type", enum_ref: 8, filter: "query_parameters:type" }],
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }],
});
sources.reports = source("power-bi/11", "/v1.0/myorg/groups/{groupId}/reports", { name: "response:value[].name", match_on: ["response:value[].name"], context: [{ input: "path_parameters:groupId", from: "path_parameters:groupId" }] });
sources.created = { ...sources.workspaces, handed_over_by: [{ operation: "fabric/20", returns: "response:id" }] };
sources.connections = source("fabric/70", "/v1/connections", { match_on: ["response:value[].displayName", "response:value[].connectionDetails.path", "response:value[].connectionDetails.type"] });
sources.gateways = source("power-bi/70", "/v1.0/myorg/gateways", { name: "response:value[].name", match_on: ["response:value[].name"] });
sources.parameters = source("power-bi/80", "/v1.0/myorg/parameters", { identity: "response:value[].name", name: "response:value[].name", match_on: ["response:value[].name"] });
sources.adminWorkspaces = source("fabric/90", "/v1/admin/workspaces", { records: "response:workspaces[]", identity: "response:workspaces[].id", name: "response:workspaces[].name", match_on: ["response:workspaces[].name"] });
sources.adminItems = source("fabric/91", "/v1/admin/items", {
  records: "response:itemEntities[]", identity: "response:itemEntities[].id", name: "response:itemEntities[].name", match_on: ["response:itemEntities[].name"],
  context: [{ input: "query_parameters:workspaceId", from: "path_parameters:workspaceId" }],
});
sources.tags = source("fabric/94", "/v1/tags");
sources.heldItems = { ...sources.items, held_by: [{ operation: "fabric/98", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName", context: [{ input: "path_parameters:workspaceId", from_producer: "path_parameters:workspaceId" }] }] };
sources.schemas = source("fabric/15", "/v1/workspaces/{workspaceId}/items/{itemId}/schemas", {
  records: "response:schemas[]", identity: "response:schemas[].name", name: "response:schemas[].name", match_on: ["response:schemas[].name"],
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }, { input: "path_parameters:itemId", from: "path_parameters:itemId" }],
});
sources.tables = source("fabric/17", "/v1/workspaces/{workspaceId}/tables", {
  records: "response:tables[]", identity: "response:tables[].name", name: "response:tables[].name", match_on: ["response:tables[].name", "response:tables[].schema"],
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }],
  composed: { parts: ["response:tables[].catalog", "response:tables[].schema", "response:tables[].name"], separator: "." },
});
sources.schemaTables = source("fabric/27", "/v1/workspaces/{workspaceId}/items/{itemId}/schemaTables", {
  records: "response:tables[]", identity: "response:tables[].name", name: "response:tables[].name", match_on: ["response:tables[].name"],
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }, { input: "path_parameters:itemId", from: "path_parameters:itemId" }],
});
sources.createdTags = { ...sources.tags, handed_over_by: [{ operation: "fabric/95", returns: "response:tags[].id" }] };
sources.newFolders = { ...sources.folders, handed_over_by: [{ operation: "fabric/6", returns: "response:id", context: [{ input: "path_parameters:workspaceId", from_producer: "path_parameters:workspaceId" }] }] };
sources.pipelines = source("fabric/11", "/v1/deploymentPipelines", { handed_over_by: [{ operation: "fabric/8", returns: "response:id" }] });
sources.pipelineStages = source("fabric/9", "/v1/deploymentPipelines/{deploymentPipelineId}/stages", { context: [{ input: "path_parameters:deploymentPipelineId", from: "path_parameters:deploymentPipelineId" }] });
sources.datasources = source("power-bi/71", "/v1.0/myorg/gateways/{gatewayId}/datasources", { name: "response:value[].datasourceName", match_on: ["response:value[].datasourceName"], context: [{ input: "path_parameters:gatewayId", from: "path_parameters:gatewayId" }] });

function list(records, show, conditions, paging = { by: "none" }) {
  return { records, scope: "caller", paging, show, conditions };
}

function member(name, required, kind, extra = {}) {
  return { member: name, required, kind, basis: "rule:test", ...extra };
}

const exportContext = [{ input: "path_parameters:groupId", from: "path_parameters:groupId" }, { input: "path_parameters:reportId", from: "path_parameters:reportId" }];

export const enums = { 8: ["DataPipeline", "Lakehouse", "Report", "SemanticModel", "GraphModel", "MLModel"], 9: ["Report", "Lakehouse"], 10: ["Owner", "Viewer"] };

const operations = {
  "fabric/1": { name: "Workspaces_List", effect: "read", path: "/v1/workspaces", members: [], lists: [list("response:value[]", ["response:value[].displayName"], [{ member: "response:value[].displayName", compare: "value", applied: "after-reading" }], continuation)] },
  "fabric/2": {
    name: "Items_List", effect: "read", path: "/v1/workspaces/{workspaceId}/items",
    members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }), member("query_parameters:type", false, "fixed_values", { source: { enum_ref: 8 } })],
    lists: [list("response:value[]", ["response:value[].displayName", "response:value[].type"], [
      { member: "response:value[].type", compare: "fixed_values", enum_ref: 8, meanings: { SemanticModel: ["dataset", "PowerBI semantic model"] }, filter: { input: "query_parameters:type" }, applied: "filter" },
      { member: "response:value[].displayName", compare: "value", applied: "after-reading" },
      { member: "response:value[].configuredBy", compare: "value", applied: "after-reading" },
      { member: "response:value[].connectionDetails.type", compare: "value", applied: "after-reading" },
      { member: "response:value[].folderId", compare: "identity", resource: { ...sources.folders, basis: "rule:test" }, applied: "after-reading" },
      { member: "response:value[].tags[].displayName", compare: "value", applied: "after-reading" },
      { member: "response:value[].tags[].id", compare: "identity", resource: { ...sources.tags, basis: "rule:test" }, applied: "after-reading" },
      { member: "response:value[].users[].identifier", compare: "value", applied: "after-reading" },
      { member: "response:value[].users[].accessRight", compare: "fixed_values", enum_ref: 10, applied: "after-reading" },
      { member: "response:value[].subscriptions[].title", compare: "value", applied: "after-reading" },
      { member: "response:value[].subscriptions[].users[].identifier", compare: "value", applied: "after-reading" },
      { member: "response:value[].subscriptions[].users[].role", compare: "value", applied: "after-reading" },
      { member: "response:value[].admins[]", compare: "value", applied: "after-reading" },
    ])],
  },
  "fabric/3": {
    name: "Items_BulkMove", effect: "write", path: "/v1/workspaces/{workspaceId}/items/bulkMove",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("body:targetFolderId", false, "identity", { source: sources.newFolders }),
      member("body:items", true, "identity", { source: sources.items, many: { element: "each element", fill: "either", max_items: 2 } }),
    ],
  },
  "fabric/4": { name: "Folders_List", effect: "read", path: "/v1/workspaces/{workspaceId}/folders", members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces })], lists: [list("response:value[]", ["response:value[].displayName"], [])] },
  "fabric/5": {
    name: "Items_RemoveLabels", effect: "write", path: "/v1/workspaces/{workspaceId}/items/removeLabels",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("body:items", true, "identity", { source: sources.items, many: { element: "each element", fill: "either" }, records: { requires: [{ member: "response:value[].type", values: ["Report"] }], basis: "ruling:test", reason: "Only reports are supported." } }),
    ],
  },
  "power-bi/10": {
    name: "Reports_Clone", effect: "write", path: "/v1.0/myorg/groups/{groupId}/reports/{reportId}/Clone",
    members: [
      member("path_parameters:groupId", true, "identity", { source: sources.groups }),
      member("path_parameters:reportId", true, "identity", { source: sources.reports }),
      member("body:name", true, "person"),
      member("body:targetWorkspaceId", false, "identity", { source: sources.groups }),
    ],
  },
  "power-bi/11": { name: "Reports_List", effect: "read", path: "/v1.0/myorg/groups/{groupId}/reports", members: [member("path_parameters:groupId", true, "identity", { source: sources.groups })], lists: [list("response:value[]", ["response:value[].name"], [])] },
  "power-bi/12": {
    name: "Reports_Delete", effect: "write", path: "/v1.0/myorg/groups/{groupId}/reports/{reportId}",
    members: [member("path_parameters:groupId", true, "identity", { source: sources.groups }), member("path_parameters:reportId", true, "identity", { source: sources.reports })],
  },
  "power-bi/13": {
    name: "Groups_List", effect: "read", path: "/v1.0/myorg/groups",
    members: [member("query_parameters:$top", true, "runtime", { source: { handled_by: "offset-paging" } }), member("query_parameters:$skip", false, "runtime", { source: { handled_by: "offset-paging" } })],
    lists: [list("response:value[]", ["response:value[].name"], [], offset)],
  },
  "fabric/60": { name: "Thing_GetDefinition", effect: "read", path: "/v1/things/getDefinition", members: [] },
  "fabric/61": {
    name: "Thing_Create", effect: "write", path: "/v1/things", slots: ["body:displayName", "body:definition.format", "body:definition.parts"],
    members: [member("body:displayName", true, "person"), member("body:definition", false, "runtime", { source: { handled_by: "definition", produced_by: "fabric/60", returns: "response:definition" } })],
  },
  "fabric/20": { name: "Workspaces_Create", effect: "write", path: "/v1/workspaces", members: [member("body:displayName", true, "person")] },
  "fabric/21": { name: "Workspaces_Describe", effect: "write", path: "/v1/workspaces/{workspaceId}", members: [member("path_parameters:workspaceId", true, "identity", { source: sources.created }), member("body:description", false, "person")] },
  "power-bi/30": { name: "Scan_Start", effect: "write", path: "/v1.0/myorg/admin/workspaces/getInfo", members: [member("body:label", true, "person")] },
  "power-bi/31": {
    name: "Scan_Status", effect: "read", path: "/v1.0/myorg/admin/workspaces/scanStatus/{scanId}",
    members: [member("path_parameters:scanId", true, "runtime", { source: { handled_by: "scan-handle", produced_by: "power-bi/30", returns: "response:id", state: { operation: "power-bi/31", context: [{ input: "path_parameters:scanId", from_producer: "response:id" }], member: "response:status", pending: ["Running"], succeeded: ["Succeeded"], failed: [], evidence: "test" } } })],
  },
  "power-bi/32": {
    name: "Reports_Export", effect: "write", path: "/v1.0/myorg/groups/{groupId}/reports/{reportId}/ExportTo",
    members: [member("path_parameters:groupId", true, "identity", { source: sources.groups }), member("path_parameters:reportId", true, "identity", { source: sources.reports }), member("body:format", true, "fixed_values", { source: { values: ["PDF"] } })],
  },
  "power-bi/33": {
    name: "Reports_ExportStatus", effect: "read", path: "/v1.0/myorg/groups/{groupId}/reports/{reportId}/exports/{exportId}",
    members: [member("path_parameters:groupId", true, "identity", { source: sources.groups }), member("path_parameters:reportId", true, "identity", { source: sources.reports }), member("path_parameters:exportId", true, "runtime", { source: { handled_by: "export-handle", produced_by: "power-bi/32", returns: "response:id", context: exportContext } })],
  },
  "power-bi/34": {
    name: "Reports_ExportFile", effect: "read", path: "/v1.0/myorg/groups/{groupId}/reports/{reportId}/exports/{exportId}/file",
    members: [
      member("path_parameters:groupId", true, "identity", { source: sources.groups }),
      member("path_parameters:reportId", true, "identity", { source: sources.reports }),
      member("path_parameters:exportId", true, "runtime", { source: { handled_by: "export-handle", produced_by: "power-bi/32", returns: "response:id", context: exportContext, state: {
        operation: "power-bi/33",
        context: [{ input: "path_parameters:groupId", from_producer: "path_parameters:groupId" }, { input: "path_parameters:reportId", from_producer: "path_parameters:reportId" }, { input: "path_parameters:exportId", from_producer: "response:id" }],
        member: "response:status", pending: ["NotStarted", "Running"], succeeded: ["Succeeded"], failed: ["Failed"], evidence: "test", basis: "ruling:test",
        result: { operation: "power-bi/34", context: [{ input: "path_parameters:groupId", from_producer: "path_parameters:groupId" }, { input: "path_parameters:reportId", from_producer: "path_parameters:reportId" }, { input: "path_parameters:exportId", from_producer: "response:id" }], evidence: "fetch the file after success" },
      } } }),
    ],
  },
  "fabric/42": {
    name: "Reference_Set", effect: "write", path: "/v1/references",
    members: [member("body:ref.referenceType", false, "fixed_values", { source: { values: ["ById", "ByVariable"] } }), member("body:ref.itemId", false, "person"), member("body:ref.workspaceId", false, "person")],
    choices: [{ at: "body:ref", choose: "exactly_one", applies: "when-present", selected_by: { member: "body:ref.referenceType", ownership: "derived" }, branches: [{ value: "ById", members: ["body:ref.itemId", "body:ref.workspaceId"], required: ["body:ref.itemId", "body:ref.workspaceId"] }, { value: "ByVariable", members: [], required: [] }], basis: "contract:discriminators" }],
  },
  "fabric/43": {
    name: "Tile_Clone", effect: "write", path: "/v1/tiles/clone",
    members: [member("body:targetGroupId", false, "identity", { source: sources.groups }), member("body:targetDashboardId", true, "identity", { source: source("fabric/44", "/v1.0/myorg/groups/{groupId}/dashboards", { context: [{ input: "path_parameters:groupId", from: "body:targetGroupId", when_absent: "my-workspace" }] }) })],
  },
  "fabric/44": { name: "Dashboards_List", effect: "read", path: "/v1.0/myorg/groups/{groupId}/dashboards", members: [member("path_parameters:groupId", true, "identity", { source: sources.groups })], lists: [list("response:value[]", ["response:value[].displayName"], [])] },
  "fabric/45": { name: "Stage_Get", effect: "read", path: "/v1/stages/{stageId}", members: [member("path_parameters:stageId", true, "identity", { source: source("fabric/46", "/v1/stages"), meanings: { 0: ["Development"], 1: ["Test"], 2: ["Production"] } })] },
  "fabric/46": { name: "Stages_List", effect: "read", path: "/v1/stages", members: [], lists: [list("response:value[]", ["response:value[].displayName"], [])] },
  "fabric/47": {
    name: "AdminItems_List", effect: "read", path: "/v1/admin/items",
    members: [],
    lists: [list("response:value[]", ["response:value[].displayName"], [
      { member: "response:value[].folderId", compare: "identity", resource: { ...source("fabric/48", "/v1/workspaces/{workspaceId}/folders", { paging: { by: "first-page-only", next: "response:next" }, context: [{ input: "path_parameters:workspaceId", from_member: "response:value[].workspaceId" }] }), basis: "rule:test" }, applied: "after-reading" },
      { member: "response:value[].shortcuts[].folderId", compare: "identity", resource: { ...source("fabric/4", "/v1/workspaces/{workspaceId}/folders", { context: [{ input: "path_parameters:workspaceId", from_member: "response:value[].workspaceId" }] }), basis: "rule:test" }, applied: "after-reading" },
      { member: "response:value[].homeFolderId", compare: "identity", resource: { ...source("fabric/4", "/v1/workspaces/{workspaceId}/folders", { context: [{ input: "path_parameters:workspaceId", from_member: "response:value[].workspaceId" }] }), basis: "rule:test" }, applied: "after-reading" },
    ])],
  },
  "fabric/48": { name: "AdminFolders_List", effect: "read", path: "/v1/workspaces/{workspaceId}/folders", members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces })], lists: [list("response:value[]", ["response:value[].displayName"], [], { by: "first-page-only", next: "response:next" })] },
  "fabric/94": { name: "Tags_List", effect: "read", path: "/v1/tags", members: [], lists: [list("response:value[]", ["response:value[].displayName"], [])] },
  "onelake/90": { name: "Path_Append", effect: "write", path: "/v1/files/append", members: [member("query_parameters:position", true, "runtime", { source: { handled_by: "transfer" } }), member("query_parameters:blockid", false, "runtime", { source: { handled_by: "block-upload" } })] },
  "onelake/92": { name: "Blob_CopyFromUrl", effect: "write", path: "/v1/files/copy", members: [member("body:source", true, "person")] },
  "onelake/93": { name: "Blob_AbortCopy", effect: "write", path: "/v1/files/abort", members: [member("query_parameters:copyid", true, "runtime", { source: { handled_by: "copy", produced_by: "onelake/92", returns: "header:x-ms-copy-id" } })] },
  "fabric/316": {
    name: "Git_GetStatus", effect: "read", path: "/v1/workspaces/{workspaceId}/git/status",
    members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces })],
    lists: [list("response:changes[]", ["response:changes[].itemMetadata.displayName"], [])],
  },
  "fabric/317": {
    name: "Git_UpdateFromGit", effect: "write", path: "/v1/workspaces/{workspaceId}/git/updateFromGit",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("body:remoteCommitHash", true, "runtime", { source: { handled_by: "git-status", produced_by: "fabric/316", returns: "response:remoteCommitHash" } }),
      member("body:workspaceHead", false, "runtime", { source: { handled_by: "git-status", produced_by: "fabric/316", returns: "response:workspaceHead" } }),
    ],
  },
  "onelake/91": { name: "Path_Lease", effect: "write", path: "/v1/files/lease", members: [member("header_parameters:x-ms-lease-id", true, "runtime", { source: { handled_by: "lease" } })] },
  "fabric/95": { name: "Tags_BulkCreate", effect: "write", path: "/v1/admin/tags/bulkCreateTags", members: [member("body:createTagsRequest", true, "person")] },
  "fabric/96": {
    name: "Items_ApplyTags", effect: "write", path: "/v1/workspaces/{workspaceId}/items/{itemId}/applyTags",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: sources.heldItems }),
      member("body:tags", true, "identity", { source: sources.createdTags, many: { element: "each element", fill: "either" } }),
    ],
  },
  "fabric/98": {
    name: "Items_ListLakehouses", effect: "read", path: "/v1/workspaces/{workspaceId}/lakehouses",
    members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces })],
    lists: [list("response:value[]", ["response:value[].displayName"], [{ member: "response:value[].displayName", compare: "value", applied: "after-reading" }])],
  },
  "fabric/99": {
    name: "Items_ApplyLabel", effect: "write", path: "/v1/workspaces/{workspaceId}/items/{itemId}/applyLabel",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: sources.heldItems }),
      member("body:label", true, "person"),
    ],
  },
  "fabric/97": { name: "Tags_Update", effect: "write", path: "/v1/admin/tags/{tagId}", members: [member("path_parameters:tagId", true, "identity", { source: sources.createdTags })] },
  "fabric/49": { name: "AdminItems_Tag", effect: "write", path: "/v1/admin/items/tag", members: [member("body:items", true, "identity", { source: source("fabric/47", "/v1/admin/items"), many: { element: "each element", fill: "either" } })] },
  "fabric/50": {
    name: "Items_Typed", effect: "write", path: "/v1/workspaces/{workspaceId}/items/typed",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("body:items[].id", true, "identity", { source: sources.items, many: { element: "each element's id", fill: "either" } }),
      member("body:items[].type", true, "same_record", { source: { input: "body:items[].id", record_member: "response:value[].type", allowed: { enum_ref: 9 } } }),
    ],
  },
  "fabric/51": { name: "Two_Lists", effect: "read", path: "/v1/two", members: [], lists: [list("response:value[]", ["response:value[].displayName"], []), list("response:other[]", ["response:other[].displayName"], [])] },
  "fabric/52": {
    name: "Items_Shared", effect: "write", path: "/v1/workspaces/{workspaceId}/items/shared",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("body:items", true, "identity", { source: sources.items, many: { element: "each element", fill: "either", max_items: 2, max_items_shared_with: ["body:others"] } }),
      member("body:others", false, "identity", { source: sources.items, many: { element: "each element", fill: "either", max_items: 2, max_items_shared_with: ["body:items"] } }),
    ],
  },
  "fabric/22": { name: "Workspaces_Delete", effect: "write", path: "/v1/workspaces/{workspaceId}", members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces })] },
  "fabric/26": { name: "Connections_Remove", effect: "write", path: "/v1/connections/{connectionId}/remove", members: [member("path_parameters:connectionId", true, "identity", { source: sources.connections, records: { excludes: [{ member: "response:value[].id", values: ["c-0"] }], basis: "ruling:test", reason: "A test showed the service answers success for the built-in connection and removes nothing." } })] },
  "fabric/23": { name: "Items_Create", effect: "write", path: "/v1/workspaces/{workspaceId}/items", members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }), member("body:displayName", true, "person")] },
  "fabric/24": {
    name: "Items_Update", effect: "write", path: "/v1/workspaces/{workspaceId}/items/{itemId}",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: { ...sources.items, handed_over_by: [{ operation: "fabric/23", returns: "response:id", context: [{ input: "path_parameters:workspaceId", from_producer: "path_parameters:workspaceId" }] }] } }),
      member("body:description", false, "person"),
    ],
  },
  "fabric/25": {
    name: "Items_Rename", effect: "write", path: "/v1/workspaces/{workspaceId}/items/{itemId}/rename",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: { ...sources.items, handed_over_by: [{ operation: "fabric/23", returns: "response:id", unbound: [{ input: "path_parameters:workspaceId", why: "producer-path-differs" }] }] } }),
    ],
  },
  "fabric/40": {
    name: "Shortcut_Create", effect: "write", path: "/v1/shortcuts",
    members: [
      member("body:target.a.path", false, "person", { form: { evidence: "a path", named: "onelake-item-path" }, existing: "onelake-path" }),
      member("body:target.b.location", false, "person"),
      member("body:role", true, "fixed_values", { source: { values: ["Owner"] } }),
      member("body:principal.id", true, "gap", { gap: "external:microsoft-entra" }),
      member("body:note", false, "gap", { gap: "no-list-in-corpus" }),
      member("body:kind", false, "option"),
    ],
    choices: [{ at: "body:target", choose: "exactly_one", applies: "always", selected_by: "presence", branches: [{ name: "a", members: ["body:target.a.path"], required: ["body:target.a.path"] }, { name: "b", members: ["body:target.b.location"], required: ["body:target.b.location"] }], basis: "rule:test" }],
  },
  "fabric/41": { name: "Thing_Needs_Gap", effect: "write", path: "/v1/thing", members: [member("body:jobType", true, "gap", { gap: "allowed-values-not-in-contract" })] },
  "fabric/70": {
    name: "Connections_List", effect: "read", path: "/v1/connections", members: [],
    lists: [list("response:value[]", ["response:value[].displayName", "response:value[].connectivityType"], [
      { member: "response:value[].displayName", compare: "value", applied: "after-reading" },
      { member: "response:value[].connectionDetails.type", compare: "value", applied: "after-reading" },
      { member: "response:value[].connectivityType", compare: "value", applied: "after-reading" },
      { member: "response:value[].timeZoneId", compare: "value", basis: "ruling:test", reason: "test", applied: "after-reading" },
      { member: "response:value[].connectionRecency.lastCredentialUsedDateTime", compare: "date", applied: "after-reading" },
      { member: "response:value[].usageCount", compare: "number", applied: "after-reading" },
      { member: "response:value[].bindings[].boundDateTime", compare: "date", applied: "after-reading" },
    ])],
  },
  "fabric/71": { name: "Connections_Delete", effect: "write", path: "/v1/connections/{connectionId}", members: [member("path_parameters:connectionId", true, "identity", { source: sources.connections })] },
  "fabric/72": { name: "Connections_Get", effect: "read", path: "/v1/connections/{connectionId}", members: [member("path_parameters:connectionId", true, "identity", { source: sources.connections })] },
  "fabric/73": { name: "Connections_BulkDelete", effect: "write", path: "/v1/connections/bulkDelete", members: [member("body:connections", true, "identity", { source: sources.connections, many: { element: "each element", fill: "either", max_items: 2 } })] },
  "fabric/74": { name: "Connections_Rename", effect: "write", path: "/v1/connections/{connectionId}", members: [member("path_parameters:connectionId", true, "identity", { source: sources.connections }), member("body:note", true, "person")] },
  "power-bi/70": { name: "Gateways_List", effect: "read", path: "/v1.0/myorg/gateways", members: [], lists: [list("response:value[]", ["response:value[].name"], [])] },
  "power-bi/71": {
    name: "Gateways_GetDatasources", effect: "read", path: "/v1.0/myorg/gateways/{gatewayId}/datasources",
    members: [member("path_parameters:gatewayId", true, "identity", { source: sources.gateways })],
    lists: [list("response:value[]", ["response:value[].datasourceName"], [{ member: "response:value[].datasourceType", compare: "value", applied: "after-reading" }])],
  },
  "power-bi/72": { name: "Gateways_Get", effect: "read", path: "/v1.0/myorg/gateways/{gatewayId}", members: [member("path_parameters:gatewayId", true, "identity", { source: sources.gateways })] },
  "power-bi/73": {
    name: "Gateways_AddDatasourceUser", effect: "write", path: "/v1.0/myorg/gateways/{gatewayId}/datasources/{datasourceId}/users",
    members: [
      member("path_parameters:gatewayId", true, "identity", { source: sources.gateways }),
      member("path_parameters:datasourceId", true, "identity", { source: sources.datasources }),
      member("body:emailAddress", true, "person"),
    ],
  },
  "power-bi/80": { name: "Parameters_List", effect: "read", path: "/v1.0/myorg/parameters", members: [], lists: [list("response:value[]", ["response:value[].name"], [{ member: "response:value[].currentValue", compare: "value", applied: "after-reading" }])] },
  "power-bi/81": {
    name: "Parameters_Update", effect: "write", path: "/v1.0/myorg/parameters/update",
    members: [
      member("body:updateDetails[].name", true, "identity", { source: sources.parameters, many: { element: "each element's name", fill: "either", max_items: 100 } }),
      member("body:updateDetails[].newValue", false, "person"),
    ],
  },
  "power-bi/82": { name: "Labels_Set", effect: "write", path: "/v1.0/myorg/labels", members: [member("body:labels[].text", true, "person"), member("body:labels[].color", false, "person")] },
  "power-bi/83": {
    name: "Rules_Set", effect: "write", path: "/v1.0/myorg/rules",
    members: [
      member("body:rules[].effect", false, "fixed_values", { source: { enum_ref: 10 } }),
      member("body:rules[].permission[].attributeName", true, "fixed_values", { source: { enum_ref: 9 } }),
      member("body:rules[].permission[].includedIn", true, "person"),
    ],
  },
  "fabric/90": { name: "AdminWorkspaces_List", effect: "read", path: "/v1/admin/workspaces", members: [], lists: [list("response:workspaces[]", ["response:workspaces[].name"], [])] },
  "fabric/91": {
    name: "AdminItems_ListAll", effect: "read", path: "/v1/admin/items",
    members: [member("query_parameters:workspaceId", false, "identity", { source: sources.adminWorkspaces })],
    lists: [list("response:itemEntities[]", ["response:itemEntities[].name"], [
      { member: "response:itemEntities[].creatorPrincipal.displayName", compare: "value", applied: "after-reading" },
      { member: "response:itemEntities[].workspaceId", compare: "identity", resource: { ...sources.adminWorkspaces, basis: "rule:test" }, filter: { input: "query_parameters:workspaceId" }, applied: "filter" },
    ])],
  },
  "fabric/92": {
    name: "Items_ListAccess", effect: "read", path: "/v1/admin/workspaces/{workspaceId}/items/{itemId}/users",
    members: [member("path_parameters:workspaceId", true, "identity", { source: sources.adminWorkspaces }), member("path_parameters:itemId", true, "identity", { source: sources.adminItems })],
  },
  "power-bi/74": { name: "Gateways_Rename", effect: "write", path: "/v1.0/myorg/gateways/{gatewayId}", members: [member("path_parameters:gatewayId", true, "identity", { source: sources.gateways }), member("body:name", true, "person")] },
};

sources.datasets = source("power-bi/160", "/v1.0/myorg/groups/{groupId}/datasets", { name: "response:value[].name", match_on: ["response:value[].name"], context: [{ input: "path_parameters:groupId", from: "path_parameters:groupId" }] });

const datasetPath = [member("path_parameters:groupId", true, "identity", { source: sources.groups }), member("path_parameters:datasetId", true, "identity", { source: sources.datasets })];

function childList(operation, context = [{ input: "path_parameters:groupId", from: "path_parameters:groupId" }, { input: "path_parameters:datasetId", from_member: "response:value[].id" }]) {
  return { member: "response:value[].id", compare: "child_list", child: { operation, records: "response:value[]", context }, applied: "after-reading", basis: "rule:child-list" };
}

Object.assign(operations, {
  "power-bi/160": {
    name: "Datasets_GetDatasetsInGroup", effect: "read", path: "/v1.0/myorg/groups/{groupId}/datasets",
    members: [member("path_parameters:groupId", true, "identity", { source: sources.groups })],
    lists: [list("response:value[]", ["response:value[].name"], [
      { member: "response:value[].name", compare: "value", applied: "after-reading" },
      { member: "response:value[].isRefreshable", compare: "fixed_values", values: [false, true], applied: "after-reading" },
      childList("power-bi/183"),
      childList("power-bi/185"),
      childList("power-bi/186", [{ input: "path_parameters:groupId", from: "path_parameters:groupId" }]),
    ])],
  },
  "power-bi/183": {
    name: "Datasets_GetRefreshHistoryInGroup", effect: "read", path: "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/refreshes",
    members: [...datasetPath, member("query_parameters:$top", false, "option")],
    lists: [list("response:value[]", ["response:value[].refreshType"], [
      { member: "response:value[].refreshType", compare: "fixed_values", values: ["Scheduled", "OnDemand", "ViaApi"], applied: "after-reading" },
      { member: "response:value[].startTime", compare: "date", applied: "after-reading" },
      { member: "response:value[].status", compare: "value", applied: "after-reading" },
      { member: "response:value[].requestId", compare: "identity", resource: { gap: "unselectable-identity", basis: "rule:test" }, applied: "after-reading" },
    ])],
  },
  "power-bi/184": { name: "Datasets_RefreshDatasetInGroup", effect: "write", path: "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/refreshes", members: datasetPath },
  "power-bi/185": { name: "Datasets_GetDatasourcesInGroup", effect: "read", path: "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/datasources", members: datasetPath },
  "power-bi/186": {
    name: "Datasets_GetParametersInGroup", effect: "read", path: "/v1.0/myorg/groups/{groupId}/datasets/{datasetId}/parameters", members: datasetPath,
    lists: [list("response:value[]", ["response:value[].name"], [{ member: "response:value[].name", compare: "value", applied: "after-reading" }])],
  },
});

sources.roleAssignments = source("fabric/75", "/v1/workspaces/{workspaceId}/roleAssignments", { name: null, match_on: [], context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }] });

const entra = { gap: "external:microsoft-entra", basis: "rule:test" };

Object.assign(operations, {
  "fabric/75": {
    name: "Workspaces_ListWorkspaceRoleAssignments", effect: "read", path: "/v1/workspaces/{workspaceId}/roleAssignments",
    members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces })],
    lists: [list("response:value[]", ["response:value[].id", "response:value[].principal.type", "response:value[].role"], [
      { member: "response:value[].principal.id", compare: "identity", resource: entra, applied: "after-reading" },
      { member: "response:value[].principal.type", compare: "fixed_values", values: ["User", "Group", "ServicePrincipal"], meanings: { ServicePrincipal: ["App registration", "application"] }, applied: "after-reading" },
      { member: "response:value[].role", compare: "fixed_values", enum_ref: 10, applied: "after-reading" },
      { member: "response:value[].principal.userDetails.userPrincipalName", compare: "value", applied: "after-reading" },
      { member: "response:value[].principal.groupDetails.groupType", compare: "value", applied: "after-reading" },
      { member: "response:value[].principal.servicePrincipalDetails.aadAppId", compare: "identity", resource: entra, applied: "after-reading" },
      { member: "response:value[].grant.origin.channel.review.state", compare: "fixed_values", values: ["Direct", "Inherited"], applied: "after-reading" },
      { member: "response:value[].grant.origin.folderId", compare: "identity", resource: { ...sources.folders, basis: "rule:test" }, applied: "after-reading" },
    ])],
  },
  "fabric/77": {
    name: "Workspaces_DeleteWorkspaceRoleAssignment", effect: "write", path: "/v1/workspaces/{workspaceId}/roleAssignments/{workspaceRoleAssignmentId}",
    members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }), member("path_parameters:workspaceRoleAssignmentId", true, "identity", { source: sources.roleAssignments })],
  },
});

const definitionRead = (name, path) => ({
  name, effect: "read", path,
  members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }), member("path_parameters:itemId", true, "identity", { source: sources.items })],
});
const definitionMembers = (required) => [
  member("body:definition.format", false, "option"),
  member("body:definition.parts[].path", required, "person"),
  member("body:definition.parts[].payload", required, "person"),
  member("body:definition.parts[].payloadType", required, "fixed_values", { source: { values: ["InlineBase64"] } }),
];
const definitionSlots = ["body:definition.format", "body:definition.parts"];
const definitionFrom = (...producers) => [{ input: "body:definition", handed_over_by: producers.map((operation) => ({ operation, returns: "response:definition" })) }];

Object.assign(operations, {
  "fabric/365": definitionRead("Items_GetItemDefinition", "/v1/workspaces/{workspaceId}/items/{itemId}/getDefinition"),
  "fabric/366": definitionRead("Items_GetItemDefinitionPreview", "/v1/workspaces/{workspaceId}/items/{itemId}/getDefinition"),
  "fabric/344": {
    name: "Items_CreateItem", effect: "write", path: "/v1/workspaces/{workspaceId}/items",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }), member("body:displayName", true, "person"),
      member("body:type", true, "fixed_values", { source: { enum_ref: 9 } }), ...definitionMembers(false),
    ],
    slots: ["path:workspaceId", "body:displayName", "body:type", ...definitionSlots],
    content: definitionFrom("fabric/365", "fabric/366"),
  },
  "fabric/383": {
    name: "Items_UpdateItemDefinition", effect: "write", path: "/v1/workspaces/{workspaceId}/items/{itemId}/updateDefinition",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }), member("path_parameters:itemId", true, "identity", { source: sources.items }), ...definitionMembers(true),
    ],
    slots: ["path:workspaceId", "path:itemId", ...definitionSlots],
    content: definitionFrom("fabric/365"),
  },
});

Object.assign(operations, {
  "fabric/6": { name: "Folders_Create", effect: "write", path: "/v1/workspaces/{workspaceId}/folders", members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }), member("body:displayName", true, "person")] },
  "fabric/7": {
    name: "Items_Move", effect: "write", path: "/v1/workspaces/{workspaceId}/items/{itemId}/move",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: sources.items }),
      member("body:targetFolderId", false, "identity", { source: sources.newFolders }),
    ],
  },
  "fabric/8": { name: "Pipelines_Create", effect: "write", path: "/v1/deploymentPipelines", members: [member("body:displayName", true, "person")] },
  "fabric/9": {
    name: "Pipelines_ListStages", effect: "read", path: "/v1/deploymentPipelines/{deploymentPipelineId}/stages",
    members: [member("path_parameters:deploymentPipelineId", true, "identity", { source: sources.pipelines })], lists: [list("response:value[]", ["response:value[].displayName"], [])],
  },
  "fabric/10": {
    name: "Pipelines_AssignWorkspaceToStage", effect: "write", path: "/v1/deploymentPipelines/{deploymentPipelineId}/stages/{stageId}/assignWorkspace",
    members: [
      member("path_parameters:deploymentPipelineId", true, "identity", { source: sources.pipelines }),
      member("path_parameters:stageId", true, "identity", { source: sources.pipelineStages }),
      member("body:workspaceId", true, "identity", { source: sources.workspaces }),
    ],
  },
  "fabric/15": {
    name: "Schemas_List", effect: "read", path: "/v1/workspaces/{workspaceId}/items/{itemId}/schemas",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: sources.items }),
      member("query_parameters:catalog", true, "same_record", { source: { input: "path_parameters:itemId", record_member: "response:value[].id" } }),
    ],
    lists: [list("response:schemas[]", ["response:schemas[].name"], [{ member: "response:schemas[].name", compare: "value", applied: "after-reading" }])],
  },
  "fabric/16": {
    name: "Tables_Create", effect: "write", path: "/v1/workspaces/{workspaceId}/items/{itemId}/tables",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: sources.heldItems }),
      member("query_parameters:catalog", true, "same_record", { source: { input: "path_parameters:itemId", record_member: "response:value[].id" } }),
      member("query_parameters:schema", true, "identity", { source: sources.schemas }),
      member("body:name", true, "person"),
    ],
  },
  "fabric/17": {
    name: "Tables_List", effect: "read", path: "/v1/workspaces/{workspaceId}/tables",
    members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces })],
    lists: [list("response:tables[]", ["response:tables[].name"], [{ member: "response:tables[].name", compare: "value", applied: "after-reading" }])],
  },
  "fabric/18": {
    name: "Tables_Refresh", effect: "write", path: "/v1/workspaces/{workspaceId}/tables/{table}/refresh",
    members: [member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }), member("path_parameters:table", true, "identity", { source: sources.tables })],
  },
  "fabric/27": {
    name: "SchemaTables_List", effect: "read", path: "/v1/workspaces/{workspaceId}/items/{itemId}/schemaTables",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: sources.items }),
      member("query_parameters:schema", true, "identity", { source: sources.schemas }),
    ],
    lists: [list("response:tables[]", ["response:tables[].name"], [{ member: "response:tables[].name", compare: "value", applied: "after-reading" }])],
  },
  "fabric/28": {
    name: "SchemaTables_Refresh", effect: "write", path: "/v1/workspaces/{workspaceId}/items/{itemId}/schemaTables/{table}/refresh",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: sources.heldItems }),
      member("path_parameters:table", true, "identity", { source: sources.schemaTables }),
    ],
  },
  "fabric/14": {
    name: "Items_CreateShortcutsInBulk", effect: "write", path: "/v1/workspaces/{workspaceId}/items/{itemId}/shortcuts/bulkCreate",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("path_parameters:itemId", true, "identity", { source: sources.heldItems }),
      member("body:requests[].name", true, "person"),
      member("body:requests[].target.workspaceId", false, "identity", { source: sources.workspaces, many: { element: "each requests[] element's target.workspaceId", fill: "either" } }),
    ],
  },
  "fabric/12": {
    name: "Items_CreateShortcuts", effect: "write", path: "/v1/workspaces/{workspaceId}/shortcuts/bulkCreate",
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: sources.workspaces }),
      member("body:requests[].name", true, "person"),
      member("body:requests[].target.itemId", false, "identity", { source: { ...sources.items, context: [{ input: "path_parameters:workspaceId", from: "body:requests[].target.workspaceId" }] }, many: { element: "each requests[] element's target.itemId", fill: "either" } }),
      member("body:requests[].target.workspaceId", false, "identity", { source: sources.workspaces, many: { element: "each requests[] element's target.workspaceId", fill: "either" } }),
    ],
  },
  "fabric/11": { name: "Pipelines_List", effect: "read", path: "/v1/deploymentPipelines", members: [], lists: [list("response:value[]", ["response:value[].displayName"], [])] },
});

export function documentOf(id) {
  const [plane, number] = id.split("/");
  const entry = operations[id];
  return { document: shape.documents.operation, plane: plane === "power-bi" ? "PowerBI" : "Fabric", spotultra_id: number, rules: "value-source-rules.json", members: entry.members, ...(entry.lists ? { lists: entry.lists } : {}), ...(entry.choices ? { choices: entry.choices } : {}), ...(entry.content ? { content: entry.content } : {}) };
}

export function rulesDocument() {
  const lines = ["rule"];
  return {
    document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded",
    choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, content: lines, same_record: lines, person: lines, basis: "basis",
  };
}

export const operationIds = Object.keys(operations);

function slotKey(name) {
  const [section, path] = name.split(":");
  const location = { path_parameters: "path", query_parameters: "query", header_parameters: "header", body: "body" }[section];
  return `${location}:${path.split(/[.[]/u)[0]}`;
}

export const noKin = Object.freeze({ status: "absent", file: "in-kind-lists.json", count: 0, reads: () => [] });

export function planningCorpus({ status = "available", kin = noKin, deprecated = {}, deprecatedInputs = {} } = {}) {
  const loaded = new Map(operationIds.map((id) => [id, { id, file: `${id}/value-source.json`, sha256: createHash("sha256").update(JSON.stringify(documentOf(id))).digest("hex"), document: documentOf(id) }]));
  const index = parentReaders(operationIds.map((id) => ({ id, path: operations[id].path, method: operations[id].effect === "read" ? "GET" : "POST", effect: operations[id].effect })), (id) => loaded.get(id));
  return {
    readers: (source) => index.readers(source),
    layer: { status, failures: [], rules_sha256: "r".repeat(64), rules_file: "value-source-rules.json", ...(status === "unavailable" ? { code: "value_sources_unavailable", reason: "no rules" } : {}), operation: (id) => loaded.get(id) },
    operation(id) {
      const entry = operations[id];
      if (!entry) return undefined;
      const [plane, reference_id] = id.split("/");
      return { id, plane, reference_id, path: entry.path, name: entry.name, summary: entry.name, effect: entry.effect, contract_sha256: "c".repeat(64) };
    },
    kin,
    valueSource: (id) => loaded.get(id),
    results(producer) {
      const found = [];
      for (const entry of loaded.values()) {
        for (const item of entry.document.members) {
          const state = item.source?.state;
          if (item.source?.produced_by === producer && state?.result && !found.some((result) => result.result_operation === state.result.operation)) {
            found.push({ state_operation: state.operation, result_operation: state.result.operation, result_context: state.result.context, evidence: state.result.evidence });
          }
        }
      }
      return found;
    },
    async enumValues(ref) { return [...enums[ref] ?? [], ...(deprecated[ref] ?? []).map((entry) => entry.value)]; },
    async enumChoices(ref) { return { values: enums[ref] ?? [], ...(deprecated[ref] === undefined ? {} : { deprecated_values: deprecated[ref] }) }; },
    async form(id) {
      const keys = new Set(operations[id].slots ?? operations[id].members.map((entry) => slotKey(entry.member)));
      return { slot_keys: keys, server_keys: new Set(), deprecated: (member) => deprecatedInputs[id]?.[member] };
    },
  };
}

export function fakeInvoker(handlers) {
  const sent = [];
  const composed = [];
  const uncertain = new Set();
  const released = [];
  return {
    sent,
    composed,
    released,
    uncertain(entry) {
      return entry.effect === "write" && uncertain.has(entry.sha256);
    },
    async compose(target) {
      const id = `${target.plane}/${target.id}`;
      const refused = handlers.refuseCompose?.(id, target.values);
      if (refused) return { error: refused === true ? { code: "invalid_input" } : refused };
      const value = { plane: target.plane, id: target.id, effect: operations[id].effect, display: { method: operations[id].effect === "read" ? "GET" : "POST", url: id, body: target.values }, sha256: createHash("sha256").update(JSON.stringify([id, target.values])).digest("hex") };
      composed.push({ id, values: target.values });
      return { composed: value };
    },
    async send(entry, invocationContext) {
      const id = `${entry.plane}/${entry.id}`;
      sent.push({ id, values: entry.display.body, account: invocationContext.account_id });
      const handler = handlers[id];
      if (!handler) throw new Error(`no handler for ${id}`);
      const outcome = await handler(entry.display.body, sent.filter((call) => call.id === id).length, entry);
      if (outcome.status === "uncertain") uncertain.add(entry.sha256);
      return outcome;
    },
    async resume(next) {
      const id = `${next.composed.plane}/${next.composed.id}`;
      sent.push({ id, resumed: true });
      return handlers.resume(next);
    },
    release(entry) { released.push(`${entry.plane}/${entry.id}`); },
  };
}

export function completed(body, extra = {}) {
  return { status: "completed", sent: true, http_status: 200, body, complete: true, ...extra };
}

export const workspaces = [{ id: "ws-abc", displayName: "ABC" }, { id: "ws-xyz", displayName: "XYZ" }, { id: "ws-dup-1", displayName: "Dup" }, { id: "ws-dup-2", displayName: "dup" }];
export const items = [
  { id: "it-1", displayName: "Sales", type: "Report", folderId: "f-1" },
  { id: "it-2", displayName: "Costs", type: "Report", folderId: "f-2" },
  { id: "it-3", displayName: "Model", type: "SemanticModel", folderId: "f-1" },
  { id: "it-4", displayName: "Margins", type: "Report", folderId: "f-1" },
];
export const folders = [{ id: "f-1", displayName: "Q1" }, { id: "f-2", displayName: "Archive" }];
export const stages = [{ id: "st-dev", displayName: "Development" }, { id: "st-test", displayName: "Test" }, { id: "st-prod", displayName: "Production" }];
export const groups = [{ id: "g-abc", name: "ABC" }, { id: "g-xyz", name: "XYZ" }, { id: "g-other", name: "Other" }];
export const reports = [{ id: "r-1", name: "Sales" }, { id: "r-2", name: "Costs" }, { id: "r-3", name: "Margins" }];

export const datasets = [{ id: "d-sales", name: "Sales" }, { id: "d-costs", name: "Costs" }, { id: "d-new", name: "New" }, { id: "d-margins", name: "Margins" }];
export const refreshes = {
  "d-sales": [{ refreshType: "Scheduled", status: "Completed", startTime: "2026-11-02T06:00:00Z" }, { refreshType: "Scheduled", status: "Failed", startTime: "2026-11-01T06:00:00Z" }],
  "d-costs": [{ refreshType: "OnDemand", status: "Completed", startTime: "2026-11-02T06:00:00Z" }],
  "d-new": [],
  "d-margins": [{ refreshType: "ViaApi", status: "failed", startTime: "2026-11-03T06:00:00Z" }],
};

export const roleAssignments = {
  "ws-abc": [
    { id: "ra-1", role: "Owner", principal: { id: "p-kelly", type: "User", userDetails: { userPrincipalName: "kelly@example.com" } }, grant: { origin: { channel: { review: { state: "Direct" } } } } },
    { id: "ra-2", role: "Viewer", principal: { id: "p-sam", type: "User", userDetails: { userPrincipalName: "sam@example.com" } } },
    { id: "ra-3", role: "Viewer", principal: { id: "p-team", type: "Group", groupDetails: { groupType: "SecurityGroup" } } },
    { id: "ra-4", role: "Owner", principal: { id: "p-app", type: "ServicePrincipal", servicePrincipalDetails: { aadAppId: "00000000-0000-0000-0000-00000000aaaa" } }, grant: { origin: { channel: { review: { state: "Inherited" } } } } },
    { id: "ra-7", role: "Viewer", principal: { id: "p-null", type: "User", userDetails: null } },
  ],
  "ws-xyz": [{ id: "ra-5", role: "Viewer", principal: { id: "p-sam", type: "User", userDetails: { userPrincipalName: "sam@example.com" } } }],
  "ws-dup-1": [{ id: "ra-6", role: "Viewer", principal: { id: "p-kelly", type: "User", userDetails: { userPrincipalName: " Kelly@Example.com" } } }],
  "ws-dup-2": [],
};

export function roleHandlers(overrides = {}) {
  return listHandlers({
    "fabric/75": (values) => completed({ value: roleAssignments[values["path:workspaceId"]] ?? [] }),
    "fabric/77": () => completed(null),
    ...overrides,
  });
}

export function refreshHandlers(overrides = {}) {
  return listHandlers({
    "power-bi/160": () => completed({ value: datasets }),
    "power-bi/183": (values) => completed({ value: refreshes[values["path:datasetId"]] ?? [] }),
    "power-bi/184": () => completed(null),
    ...overrides,
  });
}

export function listHandlers(overrides = {}) {
  return {
    "fabric/1": () => completed({ value: workspaces }),
    "fabric/2": (values) => completed({ value: items.filter((item) => values["query:type"] === undefined || item.type === values["query:type"]) }),
    "fabric/4": () => completed({ value: folders }),
    "power-bi/13": (values) => completed({ value: groups.slice(values["query:$skip"], values["query:$skip"] + values["query:$top"]) }),
    "power-bi/11": () => completed({ value: reports }),
    ...overrides,
  };
}

export const kinOperations = operationIds.map((id) => ({ id, effect: operations[id].effect, retired: false }));

const forward = {
  list: { operation: "fabric/70", records: "response:value[]", key: "response:value[].id" },
  with: { operation: "power-bi/71", records: "response:value[]", key: "response:value[].id" },
  inputs: [{ input: "path_parameters:gatewayId", from_records: "response:value[].gatewayId", and_own_source: true }],
  members: [
    { to: "response:value[].id", from: "response:value[].id" },
    { to: "response:value[].gatewayId", from: "response:value[].gatewayId" },
    { to: "response:value[].displayName", from: "response:value[].datasourceName" },
    { to: "response:value[].connectionDetails.type", from: "response:value[].datasourceType", values: [{ from: "SharePointList", to: "SharePoint", evidence: "test" }, { from: "AnalysisServices", to: "AnalysisServices", evidence: "test" }, { from: "AzureBlobs", to: "AzureBlobs", evidence: "test" }] },
  ],
};
const reverse = {
  list: { operation: "power-bi/71", records: "response:value[]", key: "response:value[].id" },
  with: { operation: "fabric/70", records: "response:value[]", key: "response:value[].id" },
  where: [{ member: "response:value[].gatewayId", equals_input: "path_parameters:gatewayId" }],
  members: [
    { to: "response:value[].id", from: "response:value[].id" },
    { to: "response:value[].gatewayId", from: "response:value[].gatewayId" },
    { to: "response:value[].datasourceName", from: "response:value[].displayName" },
    { to: "response:value[].datasourceType", from: "response:value[].connectionDetails.type", values: [{ from: "SharePoint", to: "SharePointList", evidence: "test" }, { from: "Web", to: "Web", evidence: "test" }, { from: "AzureBlobs", to: "AzureBlobs", evidence: "test" }] },
  ],
};

export function kinDocument({ writes, reads } = {}) {
  return {
    document: shape.documents.kin,
    groups: [{ id: "connections", resource: "Connections and gateway data sources", evidence: "test", reads: reads ?? [{ ...forward, ...(writes === undefined ? {} : { writes }) }, reverse] }],
  };
}

export const kinForward = forward;

export const connections = [
  { id: "c-1", displayName: "Blob", gatewayId: "gw-a", connectivityType: "PersonalCloud", connectionDetails: { type: "AzureBlobs" } },
  { id: "c-2", displayName: "Site", gatewayId: "gw-a", connectivityType: "PersonalCloud", connectionDetails: { type: "SharePoint" } },
  { id: "c-3", displayName: "Lake", gatewayId: "gw-b", connectivityType: "ShareableCloud", connectionDetails: { type: "AzureDataLakeStorage" } },
  { id: "c-4", displayName: "Page", gatewayId: "gw-a", connectivityType: "PersonalCloud", connectionDetails: { type: "Web" } },
];
export const namedConnections = [
  { id: "n-1", displayName: "CTU TPCDS", connectionDetails: { type: "MySql", path: "server-a;sales" } },
  { id: "n-2", displayName: null, connectionDetails: { type: "AzureBlobs", path: "https://one.example/a" } },
  { id: "n-3", displayName: null, connectionDetails: { type: "azureblobs", path: "https://one.example/b" } },
  { id: "n-4", displayName: "Archive", connectionDetails: { type: "AzureBlobs", path: "https://one.example/c" } },
  { id: "n-5", displayName: "Site", connectionDetails: { type: "SharePoint", path: "https://one.example/site" } },
];
export const gateways = [{ id: "gw-own", name: "Own" }, { id: "gw-a", name: "A" }];
export const datasources = {
  "gw-a": [
    { id: "C-1", gatewayId: "gw-a", datasourceType: "AzureBlobs", datasourceName: "Blob" },
    { id: "c-2", gatewayId: "gw-a", datasourceType: "SharePointList", datasourceName: "Site renamed" },
    { id: "c-9", gatewayId: "gw-a", datasourceType: "AnalysisServices" },
    { id: "c-8", gatewayId: "gw-a", datasourceType: "AnalysisServices", datasourceName: "Cube" },
  ],
  "gw-own": [{ id: "c-7", gatewayId: "gw-own", datasourceType: "SharePointList", datasourceName: "Docs" }],
};

export function connectionHandlers(overrides = {}) {
  return {
    "fabric/70": () => completed({ value: connections }),
    "fabric/71": () => completed(null),
    "fabric/73": () => completed(null),
    "fabric/74": () => completed(null),
    "fabric/72": (values) => completed({ id: values["path:connectionId"] }),
    "power-bi/70": () => completed({ value: gateways }),
    "power-bi/71": (values) => {
      const found = datasources[values["path:gatewayId"]];
      return found === undefined ? { status: "failed", sent: true, http_status: 401, error: { error_code: "PowerBINotAuthorizedException" } } : completed({ value: found });
    },
    ...overrides,
  };
}
