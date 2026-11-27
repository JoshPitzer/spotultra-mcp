import type { InvocationContext, JsonObject, OperationInvoker } from "@spotultra/server-core";
import type { PlanningCorpus } from "../planning/index.js";
import type { RunStore } from "./store.js";
import type { RunDisk } from "./disk.js";

export interface RunnerDependencies {
  readonly corpus: PlanningCorpus;
  readonly invoker: OperationInvoker;
  readonly store: RunStore;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  readonly disk?: RunDisk;
}

export interface Runner {
  handle(request: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<JsonObject>;
  idle(): Promise<void>;
  close(): void;
}
