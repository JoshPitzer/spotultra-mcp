import type { JsonObject, JsonValue } from "@spotultra/server-core";
import type { runsConfig } from "./config.js";
import type { ListRead, Pick as RunPick, RecordToken, StepResult } from "./types.js";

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
  readonly picks?: readonly RunPick[];
  readonly on_failure?: typeof runsConfig.codes.on_failure.skip;
}

export interface ReadRecord {
  readonly key: string;
  readonly read: ListRead;
}

export interface ProgressLine {
  readonly scope?: readonly unknown[];
  readonly event: string;
  readonly item: number;
  readonly name: string;
  readonly identity?: JsonValue;
  readonly once?: boolean;
  readonly step: string;
  readonly sha256?: string;
  readonly target_digest?: string;
  readonly record_digest?: string;
  readonly result?: Omit<StepResult, "continuation">;
}

export interface RunDisk {
  readonly finishedTtlMs: number;
  record(id: string, snapshot: () => RunRecord): Promise<void>;
  read(id: string, entry: ReadRecord): Promise<void>;
  tokens(id: string, tokens: ReadonlyMap<string, RecordToken>): Promise<void>;
  progress(id: string, line: ProgressLine): Promise<void>;
  remove(id: string, expiredAt?: number): Promise<void>;
  records(): Promise<readonly RunRecord[]>;
  load(id: string): Promise<SavedRun | undefined>;
  hold(id: string): Promise<boolean>;
  release(id: string): Promise<void>;
  releaseAll(): Promise<void>;
}

export interface SavedRun {
  readonly record: RunRecord;
  readonly tokens: Readonly<Record<string, RecordToken>>;
  readonly reads: readonly ReadRecord[];
  readonly lines: readonly ProgressLine[];
}
