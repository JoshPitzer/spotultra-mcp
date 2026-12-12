import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rulesDocument as rules } from "./fixtures/rules.mjs";
import { writeCorpusFile as write } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { connectApiOperations } from "./support/public-api.mjs";

const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const signal = new AbortController().signal;
const operations = {
  "1": { name: "Workspaces_ListWorkspaces", method: "GET", path: "/v1/workspaces", capability: "workspaces/workspace/list", terms: ["list workspaces"] },
  "2": { name: "Domains_ListDomainWorkspaces", method: "GET", path: "/v1/admin/domains/{domainId}/workspaces", capability: "domains/domain-workspaces/list-workspaces", terms: ["list workspaces of a domain"] },
  "3": { name: "Items_ListReports", method: "GET", path: "/v1/workspaces/{workspaceId}/reports", capability: "reports/report/list", terms: ["list reports in a workspace"] },
  "4": { name: "Workspaces_ListWorkspaces", method: "GET", path: "/v1/admin/workspaces", capability: "workspaces/admin-workspaces/list", terms: ["list every workspace in the tenant"] },
  "5": { name: "Datasets_RefreshDataset", method: "POST", path: "/v1/workspaces/{workspaceId}/datasets/{datasetId}/refreshes", capability: "semantic-models/refresh/refresh", terms: ["refresh semantic model"] },
  "6": { name: "Items_GetSemanticModel", method: "GET", path: "/v1/workspaces/{workspaceId}/semanticModels/{semanticModelId}", capability: "semantic-models/semantic-model/get", terms: ["get semantic model"] },
  "7": { name: "Git_ListWorkspaceRelations", method: "GET", path: "/v1/workspaces/{workspaceId}/git/workspaceRelations", capability: "git/git-workspace-relations/list-workspace-relations", terms: ["list workspace relations"] },
  "8": { name: "Admin_ListReports", method: "GET", path: "/v1/admin/reports", capability: "reports/admin-reports/list", terms: ["list every report in the tenant"] },
  "9": { name: "Datasets_GetRefreshHistory", method: "GET", path: "/v1/workspaces/{workspaceId}/datasets/{datasetId}/refreshes", capability: "semantic-models/refresh-history/list", terms: ["list the refresh history of a semantic model"] },
  "10": { name: "Datasets_ListDatasets", method: "GET", path: "/v1/workspaces/{workspaceId}/datasets", capability: "semantic-models/dataset/list", terms: ["list semantic models"] },
  "11": { name: "Dashboards_GetDashboardsInGroup", method: "GET", path: "/v1.0/myorg/groups/{groupId}/dashboards", capability: "dashboards/dashboard/list", terms: ["list dashboards in a workspace"] },
  "12": { name: "Dashboards_GetDashboards", method: "GET", path: "/v1.0/myorg/dashboards", capability: "dashboards/dashboard/list", terms: ["list dashboards in my workspace"] },
  "13": { name: "Items_ListOldReports", method: "GET", path: "/v1/workspaces/{workspaceId}/oldReports", capability: "reports/old-report/list", terms: ["list old reports"], deprecated: { retires_on: null, evidence: "Microsoft deprecated it.", replaced_by: [{ operation: "fabric/3" }] } },
  "15": { name: "Datasets_CancelRefresh", method: "DELETE", path: "/v1/workspaces/{workspaceId}/datasets/{datasetId}/refreshes/{refreshId}", capability: "semantic-models/refresh/cancel-refresh", terms: ["cancel a semantic model refresh"] },
  "14": { name: "Jobs_CreateSchedule", method: "POST", path: "/v1/workspaces/{workspaceId}/items/{itemId}/jobs/{jobType}/schedules", capability: "jobs/schedule/create", terms: ["create a job schedule"] },
};

async function corpus(t) {
  const root = await mkdtemp(join(tmpdir(), "structured-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "index.json", { ids: { fabric: Object.fromEntries(Object.entries(operations).map(([id, operation]) => [id, { path: "spec.json", last_updated: "2026-01-01T00:00:00Z", ...(operation.deprecated === undefined ? {} : { deprecated: operation.deprecated }) }])) } });
  for (const [id, operation] of Object.entries(operations)) {
    await write(root, `fabric/${id}/operation-contract/operation-contract.json`, {
      document: "operation-contract", plane: "Fabric", spotultra_id: id, operation: operation.name, method: operation.method, path: operation.path, host: "api.fabric.microsoft.com", execution_identity: "either",
      response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
    });
    await write(root, `fabric/${id}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: id, members: [] });
    await write(root, `fabric/${id}/what-it-does.md`, `---\ncapability: ${operation.capability}\npath: ${operation.path}\n---\n\n## What it does\n\n${operation.terms[0]} (${operation.name}).\n`);
    await write(root, `fabric/${id}/search-terms.md`, `## Search terms\n\n${operation.terms.map((term, index) => `${index + 1}. ${term}`).join("\n")}\n`);
  }
  await write(root, "routing-index.json", { entries: [] });
  await write(root, "value-source-rules.json", rules());
  await write(root, "enum/1/enum.json", { id: 1, type: "string", closed: true, values: ["a"] });
  return root;
}

async function runtimeOf(t) {
  const downloads = await mkdtemp(join(tmpdir(), "structured-downloads-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const runtime = await createApiOperationsRuntime({ corpus_root: await corpus(t), downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }) });
  t.after(() => runtime.close());
  return runtime;
}

async function searcher(t) {
  const runtime = await runtimeOf(t);
  return (request) => operationHandlers.operation_search(runtime, request, signal);
}

const ids = (found) => found.items.map((item) => item.id);

test("a structured query puts operations whose target is the resource first, preferring an exact resource over a qualified variant", async (t) => {
  const search = await searcher(t);
  const found = await search({ query: { action: "list", resource: "workspaces" } });
  assert.deepEqual(ids(found).slice(0, 2), ["fabric/1", "fabric/4"]);
  assert.ok(ids(found).indexOf("fabric/2") > 1);
  assert.ok(ids(found).indexOf("fabric/7") > ids(found).indexOf("fabric/2"));
  assert.deepEqual(found.query, { action: "list", resource: "workspaces" });
});

test("changing only the scope flips which of two report lists comes first", async (t) => {
  const search = await searcher(t);
  const inWorkspace = ids(await search({ query: { action: "list", resource: "reports", scope: "within a workspace" } }));
  const tenantWide = ids(await search({ query: { action: "list", resource: "reports", scope: "tenant-wide" } }));
  assert.deepEqual(inWorkspace.slice(0, 2), ["fabric/3", "fabric/8"]);
  assert.deepEqual(tenantWide.slice(0, 2), ["fabric/8", "fabric/3"]);
  assert.equal(ids(await search({ query: { action: "list", resource: "workspaces", scope: "tenant-wide" } }))[0], "fabric/4");
});

test("filler words in a resource are ignored, so a resource can name its container", async (t) => {
  const search = await searcher(t);
  assert.deepEqual(ids(await search({ query: { action: "list", resource: "reports in a workspace" } })).slice(0, 2), ["fabric/3", "fabric/8"]);
});

test("a scope with known words that match no report can not drop the operations matching action and resource", async (t) => {
  const search = await searcher(t);
  const found = ids(await search({ query: { action: "list", resource: "reports", scope: "domain git admin" } }));
  assert.ok(found.includes("fabric/3"));
  assert.ok(found.includes("fabric/8"));
});

test("a change verb ending a read path is a collection, not the action", async (t) => {
  const search = await searcher(t);
  const datasets = ids(await search({ query: { action: "list", resource: "datasets" } }));
  assert.equal(datasets[0], "fabric/10");
  assert.ok(datasets.indexOf("fabric/9") > datasets.indexOf("fabric/10"));
  assert.equal(ids(await search({ query: { action: "list", resource: "refreshes" } }))[0], "fabric/9");
});

test("an action-like last path segment is the action and the segment before its parameter is the target", async (t) => {
  const search = await searcher(t);
  assert.equal(ids(await search({ query: { action: "refresh", resource: "dataset" } }))[0], "fabric/5");
});

test("when no operation matches both action and resource, the lexical order of the words decides", async (t) => {
  const search = await searcher(t);
  const structured = ids(await search({ query: { action: "refresh", resource: "semantic model" } }));
  assert.equal(structured[0], "fabric/5");
});

test("an object sent as JSON text is searched as the object, trimmed, without blank fields", async (t) => {
  const search = await searcher(t);
  const native = await search({ query: { action: "list", resource: "workspaces" } });
  const encoded = await search({ query: "  {\"action\":\" list \",\"resource\":\"workspaces\",\"scope\":\"\"}" });
  assert.deepEqual(encoded, native);
});

test("counts stay lexical over the supplied phrases combined", async (t) => {
  const search = await searcher(t);
  const structured = await search({ query: { action: "list", resource: "workspaces" } });
  const words = await search({ query: "list workspaces" });
  assert.equal(structured.holding_every_word, words.holding_every_word);
  assert.equal(structured.total, structured.items.length);
  assert.deepEqual(ids(structured).sort(), ids(words).filter((id) => id !== "fabric/8").sort());
});

test("plain text queries are searched exactly as before and echoed as text", async (t) => {
  const search = await searcher(t);
  const found = await search({ query: "list workspaces" });
  assert.equal(found.query, "list workspaces");
  assert.deepEqual(ids(found), ["fabric/2", "fabric/7", "fabric/1", "fabric/4", "fabric/11", "fabric/12", "fabric/3", "fabric/10", "fabric/9", "fabric/8"]);
});

test("malformed, unknown, non-text and core-less queries are refused with a correction that names the problem", async (t) => {
  const search = await searcher(t);
  const refused = async (query, pattern) => {
    await assert.rejects(search({ query }), (error) => { assert.equal(error.code, "api_input_invalid"); assert.match(error.message, pattern); return true; });
  };
  await refused("{list workspaces", /is not a JSON object/u);
  await refused({ action: "list", verb: "x" }, /no field verb\. Its fields are action, resource, scope\./u);
  await refused({ action: 5 }, /field action must be text/u);
  await refused({ scope: "tenant" }, /needs an action or resource with at least one meaningful word/u);
  await refused({ action: "  ", resource: "" }, /needs an action or resource with at least one meaningful word/u);
  await refused({ resource: "the", scope: "tenant" }, /needs an action or resource with at least one meaningful word/u);
  await refused("{\"action\":\"!!!\"}", /needs an action or resource with at least one meaningful word/u);
  await refused(5, /must be text, or an object with action and\/or resource/u);
});

test("twins keep the group first unless the structured scope names my workspace", async (t) => {
  const search = await searcher(t);
  assert.deepEqual(ids(await search({ query: { action: "list", resource: "dashboards" } })).slice(0, 2), ["fabric/11", "fabric/12"]);
  assert.deepEqual(ids(await search({ query: { action: "list", resource: "dashboards", scope: "my workspace" } })).slice(0, 2), ["fabric/12", "fabric/11"]);
});

test("a deprecated match stays out of items and is listed apart", async (t) => {
  const search = await searcher(t);
  const found = await search({ query: { action: "list", resource: "reports" } });
  assert.equal(ids(found).includes("fabric/13"), false);
  assert.deepEqual(found.deprecated_matches.operations.map((item) => item.id), ["fabric/13"]);
});

test("a write operation ending in a noun that is also a change word keeps that noun as its target", async (t) => {
  const search = await searcher(t);
  assert.equal(ids(await search({ query: { action: "create", resource: "schedule" } }))[0], "fabric/14");
});

test("an unknown word in a structured query is reported and makes holding_every_word zero, as in the same words as text", async (t) => {
  const search = await searcher(t);
  const structured = await search({ query: { action: "list", resource: "reports", scope: "zzqxv" } });
  const text = await search({ query: "list reports zzqxv" });
  assert.equal(structured.holding_every_word, 0);
  assert.deepEqual(structured.words_in_no_operation, text.words_in_no_operation);
});

test("offset and limit page a structured result after it is ordered", async (t) => {
  const search = await searcher(t);
  const whole = ids(await search({ query: { action: "list", resource: "reports" } }));
  const page = await search({ query: { action: "list", resource: "reports" }, offset: 1, limit: 1 });
  assert.deepEqual(ids(page), whole.slice(1, 2));
  assert.equal(page.next_offset, whole.length > 2 ? 2 : null);
});

test("a field holding only filler words is treated as left out", async (t) => {
  const search = await searcher(t);
  assert.deepEqual(ids(await search({ query: { action: "list", resource: "the" } })), ids(await search({ query: { action: "list" } })));
});

test("cancelling a refresh does not outrank starting one", async (t) => {
  const search = await searcher(t);
  const found = ids(await search({ query: { action: "refresh", resource: "dataset" } }));
  assert.equal(found[0], "fabric/5");
  assert.ok(found.includes("fabric/15"));
});

test("a quantifier in the scope is not tenant coverage", async (t) => {
  const search = await searcher(t);
  assert.equal(ids(await search({ query: { action: "list", resource: "reports", scope: "all workspaces" } }))[0], "fabric/3");
  assert.equal(ids(await search({ query: { action: "list", resource: "reports", scope: "the entire tenant" } }))[0], "fabric/8");
});

test("an explicit scope decides the twin before any my-workspace words in the resource", async (t) => {
  const search = await searcher(t);
  assert.equal(ids(await search({ query: { action: "list", resource: "dashboards in my workspace", scope: "shared workspace" } }))[0], "fabric/11");
  assert.equal(ids(await search({ query: { action: "list", resource: "dashboards in my workspace" } }))[0], "fabric/12");
});

test("through the MCP server, an unknown field, an empty core and a wrong type get the field-specific correction", async (t) => {
  const client = await connectApiOperations(t, await runtimeOf(t), { name: "structured-search-test", version: "0.0.0" });
  const call = (query) => client.callTool({ name: "operation_search", arguments: { query } });
  for (const [query, pattern] of [
    [{ action: "list", verb: "x" }, /query has no field verb\. Its fields are action, resource, scope\./u],
    [{ resource: "the", scope: "tenant" }, /needs an action or resource with at least one meaningful word/u],
    [{ scope: "tenant" }, /needs an action or resource with at least one meaningful word/u],
    [5, /query must be text, or an object/u],
  ]) {
    const reply = await call(query);
    assert.equal(reply.isError, true, JSON.stringify(query));
    assert.match(reply.content[0].text, pattern);
  }
  const found = await call({ action: "list", resource: "reports" });
  assert.notEqual(found.isError, true);
});

test("scope can reorder a complete unpaged result but cannot add or drop candidates", async (t) => {
  const search = await searcher(t);
  for (const core of [{ action: "list", resource: "reports" }, { resource: "reports" }, { action: "list" }, { action: "unknownverb", resource: "datasets" }]) {
    const baseline = await search({ query: core });
    for (const scope of ["workspace", "tenant", "domain git", "my workspaces", "notarealscope"]) {
      const scoped = await search({ query: { ...core, scope } });
      assert.deepEqual(ids(scoped).sort(), ids(baseline).sort(), JSON.stringify({ core, scope }));
      assert.equal(scoped.total, baseline.total);
      assert.ok(scoped.holding_every_word <= scoped.total);
    }
  }
});

test("an unknown resource cannot fall back to a known verb or scope", async (t) => {
  const search = await searcher(t);
  for (const core of [{ resource: "zzqxv" }, { action: "list", resource: "zzqxv" }]) {
    for (const scope of ["tenant", "workspace"]) {
      const query = { ...core, scope };
      const found = await search({ query });
      assert.equal(found.total, 0);
      assert.equal(found.holding_every_word, 0);
      assert.deepEqual(found.items, []);
      assert.deepEqual(found.words_in_no_operation, ["zzqxv"]);
      assert.deepEqual(await search({ query: JSON.stringify(query) }), found);
    }
  }
});

test("personal scope is stemmed and administrative qualifiers are symmetric", async (t) => {
  const search = await searcher(t);
  for (const scope of ["my workspace", "my workspaces", "personal workspaces", "MyWorkspace"]) {
    assert.equal(ids(await search({ query: { action: "list", resource: "dashboards", scope } }))[0], "fabric/12", scope);
  }
  assert.equal(ids(await search({ query: { action: "list", resource: "admin reports" } }))[0], "fabric/8");
  assert.equal(ids(await search({ query: { action: "list", resource: "admin reports", scope: "workspace" } }))[0], "fabric/3");
});

test("native and encoded invalid fields fail with the same field error", async (t) => {
  const search = await searcher(t);
  for (const value of [null, [], {}, 0, false]) {
    const intent = { action: "list", resource: value };
    for (const query of [intent, JSON.stringify(intent)]) await assert.rejects(search({ query }), /field resource must be text/u);
  }
});
