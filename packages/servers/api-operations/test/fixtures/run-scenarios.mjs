export const connectionRef = "g1/path_parameters:connectionId";

export const lastUsed = "connectionRecency.lastCredentialUsedDateTime";

export const used = (id, displayName, lastCredentialUsedDateTime, extra = {}) => ({ id, displayName, connectionRecency: { lastCredentialUsedDateTime }, ...extra });

export const byType = (type) => ({ [connectionRef]: { match: { "connectionDetails.type": type } } });

export function workspaceAnswers() {
  return { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };
}

export function moveAnswers() {
  return {
    ...workspaceAnswers(),
    "g1/body:items": { set: { where: { type: "report" } } },
    "g1/body:targetFolderId": { match: { displayName: "Archive" } },
  };
}

export function cloneDeleteAnswers() {
  return {
    "g1/path_parameters:groupId": { match: { name: "ABC" } },
    "g1/path_parameters:reportId": { set: "all" },
    "g1/body:targetWorkspaceId": { match: { name: "XYZ" } },
    "g1/body:name": { from_record: { set: "g1/path_parameters:reportId", member: "name" } },
    "g2/path_parameters:groupId": { same_as: "g1/path_parameters:groupId" },
    "g2/path_parameters:reportId": { same_as: "g1/path_parameters:reportId" },
  };
}

export function deleteAllAnswers() {
  return {
    "g1/path_parameters:groupId": { match: { name: "ABC" } },
    "g1/path_parameters:reportId": { set: "all" },
  };
}

export function buildDeleteGoal() {
  return { operations: ["power-bi/12"] };
}

export function reportRecords() {
  return Array.from({ length: 10 }, (_, index) => ({ id: `m-${index}`, name: `Report ${index}` }));
}

export function ownershipFailure() {
  return { status: "failed", sent: true, http_status: 403, error: { code: "api_error_response", http_status: 403, error_code: "InsufficientPrivileges", error_message: "The caller is not the owner.", error_text: "x".repeat(4096) } };
}

export function datedConnections() {
  return [
    used("d-1", "Old", "2025-06-30T10:00:00Z", { usageCount: 1 }),
    used("d-2", "Eve", "2025-12-31T23:59:59.999Z", { usageCount: "12" }),
    used("d-3", "Day", "2026-01-01T00:00:00Z", { usageCount: 3 }),
    used("d-4", "Late", "2026-01-01T23:59:59Z", { usageCount: 4.5 }),
    used("d-5", "Next", "2026-01-02T00:00:00Z", { usageCount: null }),
    used("d-6", "Never", null, { usageCount: 0 }),
    { id: "d-7", displayName: "Bare" },
    used("d-8", "Odd", "last winter", { usageCount: "many" }),
    used("d-9", "Local", "2025-12-31T23:30:00", { usageCount: -2 }),
    used("d-10", "Offset", "2026-01-01T01:00:00+02:00", { usageCount: 7, bindings: [{ boundDateTime: "2024-05-01T00:00:00Z" }, { boundDateTime: "2026-03-01T00:00:00Z" }] }),
  ];
}

export function typedConnections() {
  return [
    { id: "y-1", displayName: "Reports share", connectionDetails: { type: "File" } },
    { id: "y-2", displayName: "Landing", connectionDetails: { type: " folder " } },
    { id: "y-3", displayName: "Lake", connectionDetails: { type: "AzureDataLakeStorage" } },
    { id: "y-4", displayName: "Warehouse", connectionDetails: { type: "SQL" } },
    { id: "y-5", displayName: "Untyped" },
    { id: "y-6", displayName: "Null type", connectionDetails: { type: null } },
  ];
}

export function namedWorkspaces() {
  return [
    { id: "w-1", displayName: "Test alpha" },
    { id: "w-2", displayName: "beta TEST" },
    { id: "w-3", displayName: " Contest entries " },
    { id: "w-4", displayName: "Production" },
    { id: "w-5", displayName: null },
    { id: "w-6" },
    { id: "w-7", displayName: "Café test" },
    { id: "w-8", displayName: 5 },
    { id: "w-9", displayName: ["Test"] },
  ];
}

export function taggedItems() {
  return [
    { id: "t-1", displayName: "Budget", type: "Report", tags: [{ id: "tag-fin", displayName: "Finance" }, { id: "tag-oth", displayName: "Other" }], users: [{ identifier: "ann@example.com", accessRight: "Viewer" }, { identifier: "bob@example.com", accessRight: "Owner" }] },
    { id: "t-2", displayName: "Roster", type: "Report", tags: [{ id: "tag-oth", displayName: "Other" }], users: [{ identifier: "ann@example.com", accessRight: "Owner" }] },
    { id: "t-3", displayName: "Empty", type: "Report", tags: [], users: [] },
    { id: "t-4", displayName: "Absent", type: "Report" },
    { id: "t-5", displayName: "Upper", type: "Report", tags: [{ id: "tag-fin-2", displayName: " FINANCE " }] },
    { id: "t-6", displayName: "Partial", type: "Report", tags: [{ id: "tag-team", displayName: "Finance team" }] },
    { id: "t-7", displayName: "Nulls", type: "Report", tags: null },
    { id: "t-8", displayName: "NotArray", type: "Report", tags: { id: "tag-fin", displayName: "Finance" } },
  ];
}

export function failedRefreshAnswers() {
  return {
    "g1/path_parameters:groupId": { match: { name: "ABC" } },
    "g1/path_parameters:datasetId": { set: { where: { "power-bi/183": { where: { status: "Failed" } } } } },
  };
}

export function buildRefreshGoal() {
  return { operations: ["power-bi/184"] };
}
