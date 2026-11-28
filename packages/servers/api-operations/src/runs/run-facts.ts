import { canonicalJson, digestHex } from "@spotultra/server-core";
import type { ProgressLine } from "./disk.js";
import type { PlanStep } from "../planning/index.js";
import type { RecordOrigin, RunItem, RunState } from "./types.js";

export function recordOrigin(run: RunState, record: unknown): RecordOrigin | undefined {
  return record !== null && typeof record === "object" ? run.origins.get(record) : undefined;
}

export function progressPlace(run: RunState, item: RunItem, step: string): Omit<ProgressLine, "event"> {
  const complex = item.batch !== undefined || item.outer !== undefined;
  return {
    item: item.index, name: item.name, step, ...(item === run.once ? { once: true } : {}),
    ...(item.identity === undefined ? {} : { identity: item.identity }),
    ...(complex ? { target_digest: digestHex(canonicalJson([item.batch?.identities ?? null, item.outer?.identity ?? null])) } : {}),
  };
}

export function runsOnce(run: RunState, key: string): boolean {
  return run.plan.set?.once?.includes(key) === true;
}

export function planStep(run: RunState, key: string): PlanStep | undefined {
  return run.plan.steps.find((step) => step.key === key);
}
