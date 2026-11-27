import type { PlanStep } from "../planning/index.js";
import type { RecordOrigin, RunState } from "./types.js";

export function recordOrigin(run: RunState, record: unknown): RecordOrigin | undefined {
  return record !== null && typeof record === "object" ? run.origins.get(record) : undefined;
}

export function runsOnce(run: RunState, key: string): boolean {
  return run.plan.set?.once?.includes(key) === true;
}

export function planStep(run: RunState, key: string): PlanStep | undefined {
  return run.plan.steps.find((step) => step.key === key);
}
