import { completed } from "./outcomes.mjs";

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
