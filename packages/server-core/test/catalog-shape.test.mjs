import assert from "node:assert/strict";
import test from "node:test";
import { actionGrade, contextOf, meaningful, resourceGrade, scopeFit, scopeOf, shapeOf } from "../dist/src/catalog/shape.js";
import { normalizedQuery } from "../dist/src/catalog/query.js";

function entry(fields) {
  const capability = fields.capability ?? "things/things/list";
  const [domain, area, action] = capability.split("/");
  return { effect: "read", method: "GET", domain, area, action, operation: "Things_ListThings", capability, path: "/v1/things", ...fields };
}
const noContext = contextOf([], () => undefined);
const areas = new Map([["fabric/1", new Set(["workspac"])], ["fabric/2", new Set(["group"])]]);
const areaOf = (id) => areas.get(id);

test("tenant coverage comes from an admin route or a tenant-scoped input, caller coverage from a caller-scoped input, and the other kind conflicts", () => {
  const tenant = scopeOf("tenant");
  const caller = scopeOf("workspaces I can access");
  const admin = shapeOf(entry({ path: "/v1/admin/workspaces/{workspaceId}/users", operation: "Workspaces_ListWorkspaceAccessDetails" }));
  const member = shapeOf(entry({ path: "/v1/workspaces/{workspaceId}/roleAssignments", operation: "Workspaces_ListWorkspaceRoleAssignments" }));
  const callerInput = contextOf([{ member: "path_parameters:workspaceId", operation: "fabric/1", scope: "caller" }], areaOf);
  const tenantInput = contextOf([{ member: "path_parameters:groupId", operation: "fabric/2", scope: "tenant" }], areaOf);
  assert.equal(scopeFit(admin, noContext, tenant), 1);
  assert.equal(scopeFit(member, callerInput, tenant), 0);
  assert.equal(scopeFit(member, callerInput, caller), 2);
  assert.equal(scopeFit(admin, noContext, scopeOf("shared with me")), -1);
  assert.equal(scopeFit(admin, noContext, caller), 0);
  assert.equal(scopeFit(member, tenantInput, tenant), 0);
  assert.equal(scopeFit(member, noContext, tenant), 0);
  assert.equal(scopeFit(member, callerInput, undefined), 0);
});

test("quantifiers are not tenant scope, and caller and my-workspace phrases are kept apart from containers", () => {
  assert.deepEqual(scopeOf("all workspaces"), { tenant: false, caller: false, own: false, container: ["workspac"] });
  assert.equal(scopeOf("entire tenant").tenant, true);
  assert.deepEqual(scopeOf("workspaces I can access"), { tenant: false, caller: true, own: false, container: ["workspac"] });
  assert.deepEqual(scopeOf("my workspace"), { tenant: false, caller: false, own: true, container: [] });
  assert.equal(scopeOf("the"), undefined);
});

test("a container named through the input's source operation fits a workspace scope", () => {
  const groupReports = shapeOf(entry({ path: "/v1.0/myorg/groups/{groupId}/reports", operation: "Reports_GetReportsInGroup", capability: "reports/reports/list" }));
  const viaWorkspaces = contextOf([{ member: "path_parameters:groupId", operation: "fabric/1", scope: "caller" }], areaOf);
  assert.equal(scopeFit(groupReports, viaWorkspaces, scopeOf("workspace")), 1);
  assert.equal(scopeFit(groupReports, noContext, scopeOf("workspace")), 0);
});

test("resource words the operation names itself grade direct, and words only its containers complete grade contextual", () => {
  const access = shapeOf(entry({ path: "/v1/admin/workspaces/{workspaceId}/users", operation: "Workspaces_ListWorkspaceAccessDetails", capability: "user-access/access-details/workspace" }));
  const roles = shapeOf(entry({ path: "/v1/workspaces/{workspaceId}/items/{itemId}/dataAccessRoles", operation: "OneLakeDataAccessSecurity_ListDataAccessRoles", capability: "user-access/item-data-access-roles/list" }));
  const wanted = ["workspac", "acces"];
  assert.ok(resourceGrade(access, noContext, wanted).direct > 0);
  assert.equal(resourceGrade(roles, noContext, wanted).direct, 0);
  assert.ok(resourceGrade(roles, noContext, wanted).contextual > 0);
});

test("tenant markers in a capability area or name are scope evidence, not resource words", () => {
  const admin = shapeOf(entry({ path: "/v1/admin/workspaces", operation: "Workspaces_ListWorkspaces", capability: "tenant-inventory-audit/admin-workspaces/list" }));
  const member = shapeOf(entry({ path: "/v1/workspaces", operation: "Workspaces_ListWorkspaces", capability: "workspaces-folders/workspaces/list" }));
  assert.deepEqual(resourceGrade(admin, noContext, ["workspac"]), resourceGrade(member, noContext, ["workspac"]));
});

test("an exact action outranks one only contained in the capability, and a collection read implies list", () => {
  const refresh = shapeOf(entry({ effect: "write", method: "POST", path: "/v1/datasets/{datasetId}/refreshes", operation: "Datasets_RefreshDataset", capability: "semantic-models/dataset-refresh/refresh" }));
  const cancel = shapeOf(entry({ effect: "write", method: "DELETE", path: "/v1/datasets/{datasetId}/refreshes/{refreshId}", operation: "Datasets_CancelRefresh", capability: "semantic-models/dataset-refresh/cancel-refresh" }));
  const groupReports = shapeOf(entry({ path: "/v1.0/myorg/groups/{groupId}/reports", operation: "Reports_GetReportsInGroup", capability: "reports/reports/get" }));
  assert.ok(actionGrade(refresh, ["refresh"]) > actionGrade(cancel, ["refresh"]));
  assert.equal(actionGrade(cancel, ["refresh"]), -1);
  assert.equal(actionGrade(cancel, ["cancel"]), 2);
  assert.equal(actionGrade(groupReports, ["list"], noContext), 0);
  assert.equal(actionGrade(groupReports, ["list"], contextOf([], areaOf, ["caller"])), 1);
});

test("a structured query needs an action or resource with a meaningful word, whether native or encoded", () => {
  for (const query of [{ resource: "the", scope: "tenant" }, { action: "!!!" }, "{\"resource\":\"the\"}", { action: "  ", resource: "of the" }]) {
    assert.throws(() => normalizedQuery(query), /needs an action or resource with at least one meaningful word/u);
  }
  assert.deepEqual(normalizedQuery({ action: "list", resource: "the" }), { action: "list" });
});

test("a supplier's coverage follows the matching path parameter only", () => {
  const route = shapeOf(entry({ path: "/workspaces/{workspaceId}/groups/{groupId}/widgets/{widgetId}" }));
  const inputs = contextOf([
    { member: "path_parameters:workspaceId", operation: "fabric/1", scope: "caller" },
    { member: "path_parameters:groupId", operation: "fabric/2", scope: "tenant" },
    { member: "path_parameters:widgetId", operation: "fabric/1", scope: "tenant" },
    { member: "body:workspaceId", operation: "fabric/1", scope: "tenant" },
  ], areaOf);
  assert.equal(scopeFit(route, inputs, scopeOf("workspace tenant")), 0);
  assert.equal(scopeFit(route, inputs, scopeOf("workspace caller")), 2);
  assert.equal(scopeFit(route, inputs, scopeOf("group tenant")), 2);
  assert.equal(scopeFit(route, inputs, scopeOf("group caller")), 0);
  assert.equal(scopeFit(route, inputs, scopeOf("tenant")), 0);
  assert.equal(scopeFit(route, inputs, scopeOf("caller")), 0);
});

test("domain and parent mentions alone do not establish a resource match", () => {
  const child = shapeOf(entry({ path: "/workspaces/{workspaceId}/widgets", operation: "Workspaces_ListWorkspaceWidgets", capability: "workspaces/workspace-widgets/list" }));
  for (const resource of [["workspace"], ["workspac"]]) {
    const score = resourceGrade(child, noContext, resource);
    assert.equal(score.direct, 0);
    assert.equal(score.contextual, 0);
  }
});

test("coverage is bound to the matched container even when a second input has the opposite scope", async () => {
  const { createCatalogSearch } = await import("../dist/src/catalog/search.js");
  const records = ["a", "b"].map((id) => entry({
    id, plane: "Fabric", provider: "fabric", host: "example.test", execution_identity: "either", operation: "Notes_ListNotes", path: "/workspaces/{workspaceId}/groups/{groupId}/notes",
    capability: "docs/notes/list", summary: "List notes", search_terms: [], fixed_query: {},
  }));
  const sources = (first, second) => ({ listScopes: [], inputs: [
    { member: "path_parameters:workspaceId", operation: "w", scope: first },
    { member: "path_parameters:groupId", operation: "g", scope: second },
  ] });
  let bindings = new Map();
  const search = createCatalogSearch(records, undefined, () => bindings);
  const first = async (scope) => (await search({ action: "list", resource: "notes", scope })).items[0].id;
  assert.equal(await first("tenant group"), "a");
  bindings = new Map([["a", sources("tenant", "caller")], ["b", sources("caller", "tenant")]]);
  assert.equal(await first("tenant group"), "b");
  assert.equal(await first("tenant workspace"), "a");
  assert.equal(await first("caller group"), "a");
  assert.equal(await first("caller workspace"), "b");
});

test("a parent and a domain cannot promote a child collection or a different action into a full match", async () => {
  const { fitOf, fullMatch, meaningful } = await import("../dist/src/catalog/shape.js");
  const child = shapeOf(entry({ path: "/campuses/{campusId}/rooms", operation: "Rooms_ListRooms", capability: "facilities/rooms/list" }));
  const grade = (action, resource) => fitOf(child, noContext, { action: meaningful(action), resource: meaningful(resource) });
  assert.equal(grade("list", "rooms").tier, fullMatch);
  assert.notEqual(grade("list", "campuses").tier, fullMatch);
  assert.notEqual(grade("list", "facilities").tier, fullMatch);
  assert.equal(grade("inspect", "rooms").tier, grade("list", "facilities").tier);
  assert.ok(grade("delete", "rooms").tier < grade("inspect", "rooms").tier);
});

test("an exact area alone cannot turn a parent or route category into the target", async () => {
  const { fitOf, fullMatch, meaningful } = await import("../dist/src/catalog/shape.js");
  for (const path of ["/vendors/{vendorId}/accounts", "/admin/vendors/discoverAccounts"]) {
    const child = shapeOf(entry({ path, operation: "Vendors_ListAccounts", capability: "inventory/vendors/list" }));
    const grade = (resource) => fitOf(child, noContext, { action: meaningful("list"), resource: meaningful(resource) });
    assert.notEqual(grade("vendors").tier, fullMatch);
    assert.equal(grade("accounts").tier, fullMatch);
  }
});

test("explicit verbs override method defaults for commands, including multi-part operation names", () => {
  for (const [method, effect, verb, wrong] of [["GET", "read", "Export", "list"], ["POST", "write", "Reset", "create"], ["POST", "write", "Cancel", "add"]]) {
    const item = shapeOf(entry({ method, effect, operation: "Jobs_" + verb + "_Job_(beta)", path: "/jobs/{jobId}/" + verb, capability: "tasks/jobs/" + verb }));
    assert.ok(actionGrade(item, meaningful(wrong)) < 0);
    assert.equal(actionGrade(item, meaningful(verb)), 2);
  }
});

test("list coverage is operation evidence, independent from a lookup and neutral when conflicting", () => {
  const child = shapeOf(entry({ path: "/workspaces/{workspaceId}/things" }));
  const source = [{member:"path_parameters:workspaceId",operation:"fabric/1",scope:"tenant"}];
  const score = (scopes, requested) => scopeFit(child, contextOf(source, areaOf, scopes), scopeOf(requested));
  assert.equal(score([], "tenant"), 0);
  assert.equal(score(["caller"], "caller"), 1);
  assert.equal(score(["caller"], "tenant"), -1);
  assert.equal(score(["caller", "tenant"], "caller"), 0);
  assert.equal(score(["tenant"], "tenant"), 1);
});

test("an action's owner can use its own identity supplier's vocabulary, never the parent supplier's coverage", async () => {
  const { fitOf, fullMatch, meaningful } = await import("../dist/src/catalog/shape.js");
  const job = shapeOf(entry({ method: "POST", effect: "write", path: "/groups/{groupId}/jobs/{jobId}/start", operation: "Jobs_StartJob", capability: "tasks/jobs/start" }));
  const ctx = contextOf([
    { member: "path_parameters:groupId", operation: "g", scope: "tenant" },
    { member: "path_parameters:jobId", operation: "j", scope: "caller" }
  ], id => new Set(meaningful(id === "g" ? "teams" : "tasks")));
  const grade = resource => fitOf(job,ctx,{action:meaningful("start"),resource:meaningful(resource),scope:scopeOf("tenant")});
  assert.equal(grade("tasks").tier, fullMatch);
  assert.equal(grade("tasks").scope, 0);
  assert.notEqual(grade("teams").tier, fullMatch);
});

test("a literal parent cannot promote a named child collection", async () => {
  const { fitOf, fullMatch } = await import("../dist/src/catalog/shape.js");
  const child = shapeOf(entry({path:"/vendors/supportedVendorTypes", operation:"Vendors_ListSupportedVendorTypes", capability:"catalog/vendors/list-types"}));
  const fit = fitOf(child, noContext, {action: meaningful("list"),resource: meaningful("vendors")});
  assert.notEqual(fit.tier, fullMatch);
});

test("method synonyms require compatible verbs and cannot turn a singleton read into a list", () => {
  for (const [method, verb, alias] of [["DELETE", "delete", "remove"], ["PATCH", "update", "edit"], ["POST", "add", "create"]]) {
    const shape = shapeOf(entry({ method, effect:"write", path: method === "POST" ? "/orders" : "/orders/{id}", operation:"Orders_" + verb, capability:"sales/orders/" + verb }));
    assert.ok(actionGrade(shape, meaningful(alias)) > 0);
  }
  for (const path of ["/machines/{id}/status", "/orders({id})", "/teams/{id}/connection"]) {
    const shape = shapeOf(entry({path, operation:"Orders_Get", capability:"sales/orders/get"}));
    assert.equal(actionGrade(shape, ["list"], noContext), 0);
  }
  const embedded = shapeOf(entry({path:"/teams({teamId})/orders({orderId})", operation:"Orders_Get", capability:"sales/orders/get"}));
  assert.deepEqual([...embedded.target], ["order"]);
  assert.deepEqual([...embedded.parents], ["team"]);
  assert.equal(embedded.targetMember, "path_parameters:orderId");
});

test("scope cannot override an explicit action on the same target", async () => {
  const { createCatalogSearch } = await import("../dist/src/catalog/search.js");
  const search = createCatalogSearch(["reset", "create"].map((action,index) => entry({
    id: String(index), provider:"example", plane:"Example", host:"example.test", effect:"write", method:"POST",
    path:index ? "/jobs" : "/admin/jobs/{id}/reset", operation:"Jobs_" + action,
    capability:"tasks/jobs/" + action, execution_identity:"either", summary:"Create or reset jobs", search_terms:[], fixed_query:{},
  })));
  const result = await search({action:"create", resource:"jobs",scope:"tenant"});
  assert.deepEqual(result.items.map(row=>row.id), ["1","0"]);
});
