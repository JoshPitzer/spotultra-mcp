import type { Plan, PlanRequest, Question } from "../planning/index.js";
import type { ComposedInvocation, InvocationContinuation, InvocationStatus } from "../ports/index.js";
import type { JsonObject, JsonValue } from "../shared/json.js";

export type RunStatus = "needs_answer" | "needs_confirmation" | "paused" | "stopped" | "completed" | "failed";

export type StepOutcome = InvocationStatus | "not_sent" | "awaiting_confirmation";

export interface ListRead {
  readonly records: readonly unknown[];
  readonly complete: boolean;
  readonly first_page_only: boolean;
  readonly pages: number;
}

export interface Selection {
  readonly records: readonly unknown[];
  readonly identities: readonly JsonValue[];
  readonly names: readonly string[];
  readonly read: ListRead;
  readonly excluded?: { readonly member: string; readonly values: readonly JsonValue[]; readonly names: readonly string[] };
}

export interface StepResult {
  outcome: StepOutcome;
  http_status?: number;
  body?: unknown;
  headers?: Readonly<Record<string, string>>;
  result?: Readonly<Record<string, unknown>>;
  error?: Readonly<Record<string, unknown>>;
  continuation?: InvocationContinuation;
  note?: string;
  handle_tokens?: JsonObject;
  records?: readonly unknown[];
  list_complete?: boolean;
}

export interface RunItem {
  readonly index: number;
  readonly name: string;
  readonly record?: unknown;
  readonly identity?: JsonValue;
  readonly batch?: { readonly records: readonly unknown[]; readonly identities: readonly JsonValue[]; readonly names: readonly string[] };
  readonly batch_for?: string;
  readonly steps: Map<string, StepResult>;
}

export interface PendingWrite {
  readonly step: string;
  readonly item: number;
  readonly composed: ComposedInvocation;
  readonly after?: string;
}

export interface Confirmation {
  readonly digest: string;
  readonly expires: number;
  readonly writes: readonly PendingWrite[];
}

export interface RunStop {
  readonly reason: string;
  readonly detail: string;
}

export interface RunState {
  readonly id: string;
  readonly owner: string;
  request: PlanRequest;
  plan: Plan;
  readonly projection: Readonly<Record<string, unknown>>;
  expires: number;
  status: RunStatus;
  busy: boolean;
  readonly reads: Map<string, ListRead>;
  selections: Map<string, Selection>;
  readonly lookups: Map<string, ListRead>;
  items?: RunItem[];
  confirmed: Map<string, PendingWrite>;
  confirmation?: Confirmation;
  questions: Question[];
  stop?: RunStop;
  notes: string[];
  sent: boolean;
}

export interface RecordToken {
  readonly kind: "record" | "handle";
  readonly operation: string;
  readonly value: JsonValue;
  readonly record?: unknown;
  readonly name: string;
}
