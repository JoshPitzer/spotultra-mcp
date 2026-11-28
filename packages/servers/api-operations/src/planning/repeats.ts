import type { Plan } from "./types.js";

export function repeatsPerRecord(plan: Plan): boolean {
  return plan.sets !== undefined || plan.set !== undefined && (!plan.set.fills || plan.set.outer !== undefined);
}
