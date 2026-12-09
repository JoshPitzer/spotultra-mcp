import type { LoadedValueSource } from "@spotultra/server-core";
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

export { ref, ownListRef } from "./references.js";
