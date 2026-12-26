import { PlanCatalog } from "../../dist/src/planning/build-catalog.js";
import { buildPlan } from "../../dist/src/planning/index.js";

export async function plannedOperations(corpus, request) {
  const catalogs = new Set();
  const { loaded } = PlanCatalog.prototype;
  PlanCatalog.prototype.loaded = function (...args) {
    catalogs.add(this);
    return loaded.apply(this, args);
  };
  try { await buildPlan(corpus, request); }
  finally { PlanCatalog.prototype.loaded = loaded; }
  return [...catalogs].flatMap((catalog) => [...catalog.operations.keys()]).sort();
}
