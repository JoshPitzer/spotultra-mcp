import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogSearch } from "../../../server-core/dist/src/catalog/search.js";

const entry = (id, operation, summary, path) => ({ id, provider: "fabric", plane: "Fabric", reference_id: id, domain: "d", area: "a", action: "x", capability: "c", operation, method: "POST", path, host: "h", effect: "write", execution_identity: "delegated", contract_path: "", contract_sha256: "", fixed_query: {}, summary, documents: {} });

const noLabels = new Map();

const small = createCatalogSearch([
  entry("fabric/1", "Links_RemoveAll", "Removes every sharing link of the items.", "/v1/links/removeAll"),
  entry("fabric/2", "Items_BulkMoveItems", "Moves several items into a folder.", "/v1/items/bulkMove"),
  entry("fabric/3", "Models_Refresh", "Refreshes a semantic model.", "/v1/semanticModels/{id}/refresh"),
  entry("fabric/4", "Capacities_List", "Lists the capacities.", "/v1/capacities"),
  entry("fabric/5", "Jobs_Stop", "Stopped jobs are cancelled; running ones are stopped.", "/v1/jobs/stop"),
], noLabels);

test("a path filter compares everything but the parameter names, so {} and any name inside braces find the same endpoint", async () => {
  const byPath = async (path) => (await small(undefined, 0, undefined, { path })).items.map((item) => item.id);
  assert.deepEqual(await byPath("/v1/semanticModels/{}/refresh"), ["fabric/3"]);
  assert.deepEqual(await byPath("/v1/semanticModels/{semanticModelId}/refresh"), ["fabric/3"]);
  assert.deepEqual(await byPath("/v1/semanticModels/refresh"), []);
  assert.deepEqual(await byPath("/v1/semanticmodels/{}/REFRESH"), ["fabric/3"]);
  assert.deepEqual(await byPath("/v1/capacities"), ["fabric/4"]);
});

test("provider, domain and area ignore case, spaces and separators; effect, method and path ignore case", async () => {
  const named = createCatalogSearch([
    { ...entry("power-bi/1", "Datasets_Refresh", "Refreshes a dataset.", "/v1.0/myorg/datasets/{datasetId}/refreshes"), provider: "power-bi", domain: "semantic-models", area: "dataset-refresh" },
    entry("fabric/1", "Links_RemoveAll", "Removes every sharing link of the items.", "/v1/links/removeAll"),
  ], noLabels);
  const found = async (filters) => (await named(undefined, 0, undefined, filters)).items.map((item) => item.id);
  for (const provider of ["power-bi", "Power-BI", "POWER-BI", "powerbi", "power bi", "Power_BI"]) assert.deepEqual(await found({ provider }), ["power-bi/1"], provider);
  for (const domain of ["Semantic Models", "semanticmodels", "SEMANTIC_MODELS"]) assert.deepEqual(await found({ domain }), ["power-bi/1"], domain);
  assert.deepEqual(await found({ area: "Dataset Refresh" }), ["power-bi/1"]);
  assert.deepEqual(await found({ effect: "Write" }), ["power-bi/1", "fabric/1"]);
  assert.deepEqual(await found({ effect: "READ" }), []);
  assert.deepEqual(await found({ method: "post", path: "/V1/Links/RemoveAll" }), ["fabric/1"]);
  assert.deepEqual(await found({ provider: "power" }), []);
});
