import { ended } from "./codes.js";
import { runsConfig } from "./config.js";
import type { RunRecord } from "./persistence-contracts.js";

export function runLifetime(status: string, finishedTtlMs = runsConfig.limits.finished_run_ttl_ms): number {
  return ended.includes(status) ? finishedTtlMs : Number.POSITIVE_INFINITY;
}

export function expiresAt(record: Pick<RunRecord, "status" | "stopped_at" | "written_at">, finishedTtlMs = runsConfig.limits.finished_run_ttl_ms): number {
  return (record.stopped_at ?? record.written_at) + runLifetime(record.status, finishedTtlMs);
}
