import type { RunState } from "./types.js";

export interface Restored {
  readonly restored: boolean;
  readonly status?: RunState["status"];
  readonly stop?: NonNullable<RunState["stop"]>;
}
