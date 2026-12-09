import type { ContractValidationContext } from "./options.js";
import { fail } from "./errors.js";

export interface NodeBudget {
  count: number;
}

export function consumeNode(context: ContractValidationContext, budget: NodeBudget, depth: number): void {
  budget.count += 1;
  if (budget.count > context.limits.maxNodes || depth > context.limits.maxDepth) {
    fail();
  }
}
