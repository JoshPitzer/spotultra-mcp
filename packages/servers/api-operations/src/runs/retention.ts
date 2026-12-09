import type { RunDisk, RunRecord } from "./persistence-contracts.js";
import { expiresAt } from "./lifetime.js";

export async function removeExpired(runs: RunDisk, now: number): Promise<readonly RunRecord[]> {
  const kept: RunRecord[] = [];
  for (const record of await runs.records()) {
    if (expiresAt(record, runs.finishedTtlMs) <= now) await runs.remove(record.run_id, now);
    else kept.push(record);
  }
  return kept.sort((first, second) => (first.stopped_at ?? first.written_at) - (second.stopped_at ?? second.written_at));
}
