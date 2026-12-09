import { completed } from "./outcomes.mjs";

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
