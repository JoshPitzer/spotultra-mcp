import { contractsConfig } from "../contracts/config.js";
import type { ExecutionIdentity } from "../contracts/index.js";
import { executionConfig } from "./config.js";
import type { ResolvedOperation } from "./resolve.js";

export type ExecutionLane = "delegated" | "application";

const identities = Object.fromEntries(contractsConfig.grammar.execution_identities.map((name) => [name, name])) as Record<ExecutionIdentity, ExecutionIdentity>;
export const lanes = Object.freeze(Object.fromEntries(executionConfig.invoke.identity_lanes.map((name) => [name, name]))) as { readonly [K in ExecutionLane]: K };

export function executionLane(operation: ResolvedOperation): ExecutionLane {
  return operation.contract.executionIdentity === identities.application_only ? lanes.application : lanes.delegated;
}
