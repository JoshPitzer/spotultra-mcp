import { roles } from "./codes.js";
import type { PlanSet, PlanStep } from "./types.js";

export function outerScopes(set: Pick<PlanSet, "ancestors" | "outer">): readonly string[] {
  return set.ancestors ?? (set.outer ? [set.outer] : []);
}

export function readPrerequisites(steps: readonly PlanStep[], roots: readonly string[]): ReadonlySet<string> {
  const byKey = new Map(steps.map((step) => [step.key, step]));
  const reads = new Set<string>();
  const visit = (key: string): void => {
    const step = byKey.get(key);
    if (!step || step.role === roles.goal || reads.has(key)) return;
    reads.add(key);
    for (const before of step.after) visit(before);
  };
  for (const root of roots) visit(root);
  return reads;
}

export function goalsBefore(steps: readonly PlanStep[], key: string): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const visit = (current: string): void => {
    if (seen.has(current)) return;
    seen.add(current);
    for (const before of steps.find((step) => step.key === current)?.after ?? []) {
      if (steps.find((step) => step.key === before)?.role === roles.goal) found.add(before);
      else visit(before);
    }
  };
  visit(key);
  return [...found];
}
