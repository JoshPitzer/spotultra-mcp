import { createReplacingWriter, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { ListRead, RecordToken, StepResult } from "./types.js";

const { disk, limits } = runsConfig;

export interface RunRecord {
  readonly run_id: string;
  readonly owner: string;
  readonly start_token?: string;
  readonly goal: JsonValue;
  readonly answers: JsonValue;
  readonly projection: JsonObject;
  readonly plan_sha256: string;
  readonly status: string;
  readonly written_at: number;
  readonly stopped_at?: number;
  readonly stop?: JsonObject;
  readonly questions?: JsonValue;
  readonly result?: JsonValue;
}

export interface ReadRecord {
  readonly key: string;
  readonly read: ListRead;
}

export interface ProgressLine {
  readonly event: string;
  readonly item: number;
  readonly once?: boolean;
  readonly step: string;
  readonly sha256?: string;
  readonly result?: Omit<StepResult, "continuation">;
}

export interface RunDisk {
  record(id: string, snapshot: () => RunRecord): Promise<void>;
  read(id: string, entry: ReadRecord): Promise<void>;
  tokens(id: string, tokens: ReadonlyMap<string, RecordToken>): Promise<void>;
  progress(id: string, line: ProgressLine): Promise<void>;
  remove(id: string): Promise<void>;
  records(): Promise<readonly RunRecord[]>;
}

export async function removeExpired(runs: RunDisk, now: number): Promise<void> {
  for (const record of await runs.records()) {
    const since = record.status === limits.running_status ? record.written_at : record.stopped_at ?? record.written_at;
    if (since + limits.run_ttl_ms <= now) await runs.remove(record.run_id);
  }
}

function text(value: unknown): string {
  return JSON.stringify(value, null, disk.indent);
}

export function createRunDisk(root: string): RunDisk {
  const writer = createReplacingWriter(root);
  const chains = new Map<string, Promise<void>>();
  const counts = new Map<string, number>();
  function queued(id: string, work: () => Promise<void>): Promise<void> {
    const before = chains.get(id) ?? Promise.resolve();
    const next = before.then(work, work);
    const held = next.catch(() => undefined);
    chains.set(id, held);
    void held.then(() => { if (chains.get(id) === held) chains.delete(id); });
    return next;
  }
  async function readsWritten(id: string): Promise<number> {
    const known = counts.get(id);
    if (known !== undefined) return known;
    const found = (await writer.list([id, disk.reads_folder])).length;
    counts.set(id, found);
    return found;
  }
  return Object.freeze({
    record: (id: string, snapshot: () => RunRecord) => queued(id, async () => { await writer.write([id, disk.run_file], text(snapshot())); }),
    read: (id: string, entry: ReadRecord) => queued(id, async () => {
      const number = await readsWritten(id) + 1;
      counts.set(id, number);
      await writer.write([id, disk.reads_folder, String(number).padStart(disk.read_digits, disk.read_pad) + disk.read_suffix], text(entry));
    }),
    tokens: (id: string, tokens: ReadonlyMap<string, RecordToken>) => queued(id, async () => { await writer.write([id, disk.tokens_file], text(Object.fromEntries(tokens))); }),
    progress: (id: string, line: ProgressLine) => queued(id, async () => { await writer.append([id, disk.progress_file], JSON.stringify(line) + disk.line_end); }),
    remove: (id: string) => queued(id, async () => {
      counts.delete(id);
      await writer.remove([id]);
    }),
    async records(): Promise<readonly RunRecord[]> {
      const found: RunRecord[] = [];
      for (const id of await writer.list([])) {
        const content = await writer.read([id, disk.run_file]).catch(() => undefined);
        if (content === undefined) continue;
        let value: unknown;
        try { value = JSON.parse(content); } catch { continue; }
        if (isObject(value) && value.run_id === id && typeof value.owner === "string") found.push(value as unknown as RunRecord);
      }
      return found;
    },
  });
}
