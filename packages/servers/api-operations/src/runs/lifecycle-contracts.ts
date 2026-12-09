import type { RunState } from "./types.js";

export interface RunStatusPort {
  status(value: RunState["status"]): void;
  stop(value: NonNullable<RunState["stop"]>): void;
}
