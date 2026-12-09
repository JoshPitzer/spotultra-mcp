import { completed } from "./outcomes.mjs";
import { listHandlers } from "./list-handlers.mjs";

export const datasets = [{ id: "d-sales", name: "Sales" }, { id: "d-costs", name: "Costs" }, { id: "d-new", name: "New" }, { id: "d-margins", name: "Margins" }];
export const refreshes = {
  "d-sales": [{ refreshType: "Scheduled", status: "Completed", startTime: "2026-11-02T06:00:00Z" }, { refreshType: "Scheduled", status: "Failed", startTime: "2026-11-01T06:00:00Z" }],
  "d-costs": [{ refreshType: "OnDemand", status: "Completed", startTime: "2026-11-02T06:00:00Z" }],
  "d-new": [],
  "d-margins": [{ refreshType: "ViaApi", status: "failed", startTime: "2026-11-03T06:00:00Z" }],
};

export function refreshHandlers(overrides = {}) {
  return listHandlers({
    "power-bi/160": () => completed({ value: datasets }),
    "power-bi/183": (values) => completed({ value: refreshes[values["path:datasetId"]] ?? [] }),
    "power-bi/184": () => completed(null),
    ...overrides,
  });
}
