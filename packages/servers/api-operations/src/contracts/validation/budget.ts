import { fail } from "./errors.js";
import { bounds } from "./options.js";

export interface NodeBudget {
  count: number;
}

export function consumeNode(budget: NodeBudget, depth: number): void {
  budget.count += 1;
  if (budget.count > bounds().maxNodes || depth > bounds().maxDepth) {
    fail();
  }
}
