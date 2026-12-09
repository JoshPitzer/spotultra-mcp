import { completed } from "./outcomes.mjs";
import { listHandlers } from "./list-handlers.mjs";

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
