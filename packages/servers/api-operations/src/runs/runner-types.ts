import type { InvocationContext, JsonObject, OperationInvoker, Sleep } from "@spotultra/server-core";
import type { PlanningCorpus, PlanningOperation } from "../planning/execution-contract.js";
import type { RunStore } from "./store.js";
import type { RunDisk } from "./persistence-contracts.js";

export interface AcceptedReads {
  readOnPath(operation: string): PlanningOperation | undefined;
  readOfRecord?(operation: string): PlanningOperation | undefined;
  readAt(location: string): { readonly operation: PlanningOperation; readonly values: Readonly<Record<string, string>> } | undefined;
}

export interface RunnerDependencies {
  readonly acceptedReads?: AcceptedReads;
  readonly corpus: PlanningCorpus;
  readonly invoker: OperationInvoker;
  readonly store: RunStore;
  readonly now?: () => number;
  readonly sleep?: Sleep;
  readonly disk?: RunDisk;
  readonly waitLimit?: () => number | undefined;
  readonly wait?: Sleep;
}

export interface Runner {
  handle(request: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<JsonObject>;
  handleWithInvocation?(request: JsonObject, invocation: () => Promise<InvocationContext>, signal: AbortSignal): Promise<JsonObject>;
  idle(): Promise<void>;
  close(): void | Promise<void>;
}

export interface OwnedRunner extends Runner {
  close(abortWorkers?: boolean): Promise<void>;
}
