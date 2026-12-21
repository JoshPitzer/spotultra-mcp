import type { ChildList, IdentitySource, JsonObject, JsonValue, ListCondition, ListEntry, ValueMember } from "@spotultra/server-core";
import type { Binding, PlanKin, OwnList, PlanStep, StepRole, UnlistedProbe } from "./types.js";

export type ChoiceStatus = "free" | "required" | "not_chosen" | "awaiting";

export interface Known {
  readonly presets: ReadonlyMap<string, { readonly value: JsonValue }>;
  readonly choices: ReadonlyMap<string, ChoiceStatus>;
}

export interface Beside {
  readonly consumer?: string;
  readonly list: ListEntry;
  readonly offered: readonly ListCondition[];
  readonly where: Readonly<Record<string, JsonValue>>;
}

export interface MutableStep {
  key: string;
  operation: string;
  name: string;
  effect: PlanStep["effect"];
  role: StepRole;
  serves?: string;
  source?: IdentitySource;
  list?: ListEntry;
  repeat?: string;
  in_kind?: PlanKin[];
  if_unlisted?: UnlistedProbe[];
  own?: OwnList[];
  held?: string;
  at?: readonly number[];
  after: Set<string>;
}

export interface PlannedSet {
  readonly source_ref?: string;
  readonly ref: string;
  readonly step: string;
  readonly fills: boolean;
  readonly source?: IdentitySource;
  readonly list?: ListEntry;
}

export interface Deferred {
  readonly ref: string;
  readonly consumer: string;
  readonly depth: number;
  readonly kind: ValueMember["kind"];
  readonly source: IdentitySource | ChildList;
  readonly role: StepRole;
  readonly held?: string;
  readonly serves?: string;
  readonly at?: readonly number[];
  readonly conditions?: Readonly<Record<string, Binding>>;
}

export interface OfferedValues {
  readonly current: readonly JsonValue[];
  readonly view: JsonObject;
}

export interface SupplierQueue {
  defer(task: Deferred): void;
}

export type StepView = Omit<Readonly<MutableStep>, "after"> & { readonly after: ReadonlySet<string> };
