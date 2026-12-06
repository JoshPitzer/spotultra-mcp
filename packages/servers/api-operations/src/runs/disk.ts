import { createReplacingWriter, isObject, randomHex, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { createReadStream } from "node:fs";
import { constants } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { stringifyChunked } from "@discoveryjs/json-ext";
import Assembler from "stream-json/assembler.js";
import { parser, type Token } from "stream-json/parser.js";
import { runLifetime } from "./codes.js";
import { runsConfig } from "./config.js";
import type { ListRead, Pick as RunPick, RecordToken, StepResult } from "./types.js";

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

interface Holder {
  readonly pid: number;
  readonly instance: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === disk.no_process_error);
  }
}

export interface SavedRun {
  readonly record: RunRecord;
  readonly tokens: Readonly<Record<string, RecordToken>>;
  readonly reads: readonly ReadRecord[];
  readonly lines: readonly ProgressLine[];
}

function parsed(content: string | undefined): unknown {
  if (content === undefined) return undefined;
  try { return JSON.parse(content); } catch { return undefined; }
}

async function savedRead(path: string): Promise<unknown> {
  const document = new Assembler();
  const tokens = parser.asStream({ streamValues: false });
  try {
    await pipeline(createReadStream(path), tokens, async (source: AsyncIterable<Token>) => {
      for await (const token of source) document.consume(token);
    });
  } catch (error) {
    if (error instanceof Error && "errno" in error && error.errno === -constants.errno.ENOENT) return undefined;
    if (error === tokens.errored && error instanceof Error && !("code" in error)) return undefined;
    throw error;
  }
  return document.current;
}

function recordOf(id: string, value: unknown): RunRecord | undefined {
  return isObject(value) && value.run_id === id && typeof value.owner === "string" && typeof value.plan_sha256 === "string" && typeof value.status === "string" && isObject(value.answers) ? value as unknown as RunRecord : undefined;
}

export function expiresAt(record: Pick<RunRecord, "status" | "stopped_at" | "written_at">, finishedTtlMs = limits.finished_run_ttl_ms): number {
  return (record.stopped_at ?? record.written_at) + runLifetime(record.status, finishedTtlMs);
}

export async function removeExpired(runs: RunDisk, now: number): Promise<readonly RunRecord[]> {
  const kept: RunRecord[] = [];
  for (const record of await runs.records()) {
    if (expiresAt(record, runs.finishedTtlMs) <= now) await runs.remove(record.run_id, now);
    else kept.push(record);
  }
  return kept.sort((first, second) => (first.stopped_at ?? first.written_at) - (second.stopped_at ?? second.written_at));
}

function text(value: unknown): string {
  return JSON.stringify(value, null, disk.indent);
}

export function createRunDisk(root: string, finishedTtlMs = limits.finished_run_ttl_ms): RunDisk {
  const writer = createReplacingWriter(root);
  const chains = new Map<string, Promise<void>>();
  const counts = new Map<string, number>();
  const instance = randomHex(limits.random_bytes);
  const holding = new Set<string>();
  function holderOf(content: string | undefined): Holder | undefined {
    const value = parsed(content);
    return isObject(value) && typeof value.pid === "number" && typeof value.instance === "string" ? { pid: value.pid, instance: value.instance } : undefined;
  }
  async function claim(id: string): Promise<boolean> {
    if (holding.has(id)) return true;
    const mine = JSON.stringify({ pid: process.pid, instance });
    if (!await writer.create([id, disk.holder_file], mine)) {
      const content = await writer.read([id, disk.holder_file]);
      const holder = holderOf(content);
      if (holder?.instance !== instance) {
        if (holder && alive(holder.pid)) return false;
        if (content !== undefined) await writer.delete([id, disk.holder_file]);
        if (!await writer.create([id, disk.holder_file], mine)) return false;
      }
    }
    holding.add(id);
    return true;
  }
  async function releaseHeld(id: string): Promise<void> {
    if (!holding.delete(id)) return;
    counts.delete(id);
    if (holderOf(await writer.read([id, disk.holder_file]))?.instance === instance) await writer.delete([id, disk.holder_file]);
  }
  function release(id: string): Promise<void> {
    return queued(id, () => releaseHeld(id));
  }
  function queued<T>(id: string, work: () => Promise<T>): Promise<T> {
    const before = chains.get(id) ?? Promise.resolve();
    const next = before.then(work, work);
    const held: Promise<void> = next.then(() => undefined, () => undefined);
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
    finishedTtlMs,
    record: (id: string, snapshot: () => RunRecord) => queued(id, async () => { await writer.write([id, disk.run_file], text(snapshot())); }),
    read: (id: string, entry: ReadRecord) => queued(id, async () => {
      const number = await readsWritten(id) + 1;
      const chunks = Readable.from(stringifyChunked(entry, { space: disk.indent }), { objectMode: false });
      await writer.write([id, disk.reads_folder, String(number).padStart(disk.read_digits, disk.read_pad) + disk.read_suffix], chunks);
      counts.set(id, number);
    }),
    tokens: (id: string, tokens: ReadonlyMap<string, RecordToken>) => queued(id, async () => { await writer.write([id, disk.tokens_file], text(Object.fromEntries(tokens))); }),
    progress: (id: string, line: ProgressLine) => queued(id, async () => { await writer.append([id, disk.progress_file], JSON.stringify(line) + disk.line_end); }),
    remove: (id: string, expiredAt?: number) => queued(id, async () => {
      const alreadyHeld = holding.has(id);
      const expired = async () => {
        const record = recordOf(id, parsed(await writer.read([id, disk.run_file])));
        return record !== undefined && expiredAt !== undefined && expiresAt(record, finishedTtlMs) <= expiredAt;
      };
      if (expiredAt !== undefined && !alreadyHeld && !await expired()) return;
      if (!await claim(id)) return;
      try {
        if (expiredAt !== undefined && !await expired()) return;
        await writer.remove([id]);
        counts.delete(id);
        holding.delete(id);
      } finally {
        if (!alreadyHeld) await releaseHeld(id);
      }
    }),
    hold: (id: string) => queued(id, () => claim(id)),
    release,
    async releaseAll(): Promise<void> {
      await Promise.all([...holding].map(release));
    },
    async records(): Promise<readonly RunRecord[]> {
      const found: RunRecord[] = [];
      for (const id of await writer.list([])) {
        const record = recordOf(id, parsed(await writer.read([id, disk.run_file]).catch(() => undefined)));
        if (record !== undefined) found.push(record);
      }
      return found;
    },
    async load(id: string): Promise<SavedRun | undefined> {
      const record = recordOf(id, parsed(await writer.read([id, disk.run_file]).catch(() => undefined)));
      if (record === undefined) return undefined;
      const tokens = parsed(await writer.read([id, disk.tokens_file]));
      const reads: ReadRecord[] = [];
      const names = await writer.list([id, disk.reads_folder]);
      for (const name of names) {
        const entry = await savedRead(writer.path([id, disk.reads_folder, name]));
        if (isObject(entry) && typeof entry.key === "string" && isObject(entry.read)) reads.push(entry as unknown as ReadRecord);
      }
      counts.set(id, names.length);
      const lines = (await writer.read([id, disk.progress_file]) ?? "").split(disk.line_end).map(parsed).filter((line): line is ProgressLine => isObject(line) && typeof line.event === "string" && typeof line.item === "number" && typeof line.step === "string");
      return { record, tokens: isObject(tokens) ? tokens as unknown as Readonly<Record<string, RecordToken>> : {}, reads, lines };
    },
  });
}
