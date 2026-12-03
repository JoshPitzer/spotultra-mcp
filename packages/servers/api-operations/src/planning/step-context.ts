import type { LoadedValueSource } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import type { Binding, PlanningForm, PlanningOperation } from "./types.js";

export interface StepContext {
  readonly key: string;
  readonly operation: PlanningOperation;
  readonly loaded: LoadedValueSource;
  readonly form: PlanningForm;
  readonly goalIndex?: number;
  readonly bound: ReadonlyMap<string, Binding>;
  readonly consumer?: string;
  readonly depth: number;
}

export function ref(...parts: string[]): string {
  return parts.join(planningConfig.refs.separator);
}

export function ownListRef(step: string): string {
  return ref(step, planningConfig.refs.own_list);
}
