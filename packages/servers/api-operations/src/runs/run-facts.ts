import { canonicalJson, digestHex } from "@spotultra/server-core";
import type { ProgressLine } from "./disk.js";
import type { PlanStep } from "../planning/index.js";
import type { RecordOrigin, RunItem, RunState } from "./types.js";

export function recordOrigin(run: RunState, record: unknown): RecordOrigin | undefined {
  return record !== null && typeof record === "object" ? run.origins.get(record) : undefined;
}

export function targetScope(item: RunItem): readonly unknown[] | undefined {
  if (item.setRef === undefined && item.outer?.outer === undefined) return undefined;
  const owners = [];
  for (let owner = item.outer; owner; owner = owner.outer) owners.push([owner.ref, owner.identity]);
  return [item.setRef ?? null, owners];
}

export function appliesToItem(step: PlanStep, item: RunItem): boolean {
  return item.setRef === undefined || step.repeat === item.setRef;
}

export function progressPlace(run: RunState, item: RunItem, step: string): Omit<ProgressLine, "event"> {
  const scope = targetScope(item);
  const complex = item.batch !== undefined || item.outer !== undefined;
  return {
    item: item.index, name: item.name, step, ...(scope ? { scope } : {}), ...(item === run.once ? { once: true } : {}),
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
