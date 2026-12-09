import { ApiOperationsError, type InvocationOutcome, type JsonObject } from "@spotultra/server-core";
import type { Question } from "../planning/execution-contract.js";
import { runsConfig } from "./config.js";

const { codes, limits } = runsConfig;
const stops = codes.stop_reasons;
type StopReason = (typeof stops)[keyof typeof stops] | InvocationOutcome["status"] | typeof limits.cancelled_reason | typeof limits.paused_reason;

export class RunStop extends Error {
  constructor(readonly reason: StopReason, readonly detail: string, readonly question?: Question, readonly outcome?: InvocationOutcome, readonly facts?: JsonObject) {
    super(detail);
  }
}

export class Cancelled {}

export class Closing {}

export function refuse(entry: { readonly code: string; readonly message: string }): never {
  throw new ApiOperationsError(entry.code, entry.message);
}
