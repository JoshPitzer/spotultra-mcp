import { randomHex } from "@spotultra/server-core";
import { runLifetime } from "./lifetime.js";
import { runsConfig } from "./config.js";
import type { RecordOrigin, RecordToken, RunState } from "./types.js";

const { limits } = runsConfig;

interface Held<T> {
  value: T | undefined;
  readonly owner: string;
  readonly tag?: string;
  expires: number;
}

class EntryStore<T> {
  private readonly resident = new Map<string, Held<T>>();
  private readonly entries = new Map<string, Held<T>>();

  constructor(private readonly ttl: (value: T) => number, private readonly max: number | undefined, private readonly now: () => number, private readonly working: (value: T) => boolean, private readonly renewed: boolean, private readonly dropped: (key: string) => void) {}

  private drop(key: string): void {
    this.resident.delete(key);
    this.entries.delete(key);
    this.dropped(key);
  }

  private busy(entry: Held<T>): boolean {
    return entry.value !== undefined && this.working(entry.value);
  }

  private live(entry: Held<T>): boolean {
    return this.busy(entry) || entry.expires > this.now();
  }

  private prune(): void {
    for (const [key, entry] of this.entries) if (!this.live(entry)) this.drop(key);
    if (this.max === undefined) return;
    for (const [key, entry] of this.entries) {
      if (this.entries.size < this.max) break;
      if (!this.busy(entry)) this.drop(key);
    }
  }

  put(key: string, value: T, owner: string, tag?: string): void {
    const held = this.entries.get(key);
    if (held !== undefined) {
      held.value = value;
      held.expires = this.now() + this.ttl(value);
      if (this.max === undefined) {
        this.resident.delete(key);
        this.resident.set(key, held);
      }
      return;
    }
    this.prune();
    const entry = { value, owner, ...(tag === undefined ? {} : { tag }), expires: this.now() + this.ttl(value) };
    this.entries.set(key, entry);
    if (this.max === undefined) this.resident.set(key, entry);
  }

  trim(target: number, eligible: (value: T) => boolean, unload: (value: T) => void): void {
    if (this.resident.size <= target) return;
    const idle = Array.from(this.resident).filter(([, entry]) => entry.value !== undefined && !this.busy(entry) && eligible(entry.value));
    for (let i = 0; i < idle.length - target; i++) {
      const [key, entry] = idle[i]!;
      unload(entry.value!);
      entry.value = undefined;
      this.resident.delete(key);
    }
  }

  know(key: string, owner: string, expires: number, tag?: string): void {
    if (!this.entries.has(key)) this.entries.set(key, { value: undefined, owner, ...(tag === undefined ? {} : { tag }), expires });
  }

  forgetUnloaded(key: string, owner: string): void {
    const entry = this.entries.get(key);
    if (entry && entry.owner === owner && entry.value === undefined) this.entries.delete(key);
  }

  expire(key: string, expires: number): void {
    const entry = this.entries.get(key);
    if (entry !== undefined) entry.expires = expires;
  }

  get(key: string, owner: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined || entry.owner !== owner || !this.live(entry)) return undefined;
    if (this.renewed && entry.value !== undefined) entry.expires = this.now() + this.ttl(entry.value);
    if (this.max === undefined && entry.value !== undefined) {
      this.resident.delete(key);
      this.resident.set(key, entry);
    }
    return entry.value;
  }

  renew(key: string): void {
    const entry = this.entries.get(key);
    if (entry?.value !== undefined) entry.expires = this.now() + this.ttl(entry.value);
  }

  tagged(owner: string, tag: string): string | undefined {
    for (const [key, entry] of this.entries) if (entry.owner === owner && entry.tag === tag && this.live(entry)) return key;
    return undefined;
  }

  clear(): void {
    this.entries.clear();
    this.resident.clear();
  }
}

export interface RunStore {
  readonly finishedTtlMs: number;
  readonly origins: WeakMap<object, RecordOrigin>;
  create(owner: string, build: (id: string) => RunState): RunState;
  run(id: string, owner: string): RunState | undefined;
  started(owner: string, startToken: string): string | undefined;
  forgetUnloaded(id: string, owner: string): void;
  stopped(id: string): void;
  known(id: string, owner: string, expires: number, startToken?: string): void;
  adopt(run: RunState, expires: number): void;
  trim(eligible: (run: RunState) => boolean, unload: (run: RunState) => void): void;
  token(value: RecordToken, owner: string): string;
  keep(key: string, value: RecordToken, owner: string): void;
  resolve(key: string, owner: string): RecordToken | undefined;
  clear(): void;
}

export function createRunStore(now: () => number = Date.now, dropped: (id: string) => void = () => undefined, finishedTtlMs = limits.finished_run_ttl_ms): RunStore {
  const runs = new EntryStore<RunState>((run) => runLifetime(run.status, finishedTtlMs), undefined, now, (run) => run.busy, false, dropped);
  const tokens = new EntryStore<RecordToken>(() => limits.token_ttl_ms, limits.max_tokens, now, () => false, true, () => undefined);
  return Object.freeze({
    finishedTtlMs,
    origins: new WeakMap<object, RecordOrigin>(),
    create(owner: string, build: (id: string) => RunState): RunState {
      const id = randomHex(limits.random_bytes);
      const state = build(id);
      runs.put(id, state, owner, state.start_token);
      return state;
    },
    run: (id: string, owner: string) => runs.get(id, owner),
    started: (owner: string, startToken: string) => runs.tagged(owner, startToken),
    forgetUnloaded: (id: string, owner: string) => runs.forgetUnloaded(id, owner),
    stopped: (id: string) => runs.renew(id),
    known: (id: string, owner: string, expires: number, startToken?: string) => runs.know(id, owner, expires, startToken),
    adopt(run: RunState, expires: number): void {
      runs.put(run.id, run, run.owner, run.start_token);
      runs.expire(run.id, expires);
    },
    trim: (eligible: (run: RunState) => boolean, unload: (run: RunState) => void) => runs.trim(limits.run_cache_target, eligible, unload),
    token(value: RecordToken, owner: string): string {
      const key = randomHex(limits.random_bytes);
      tokens.put(key, value, owner);
      return key;
    },
    keep: (key: string, value: RecordToken, owner: string) => { tokens.put(key, value, owner); },
    resolve: (key: string, owner: string) => tokens.get(key, owner),
    clear(): void {
      runs.clear();
      tokens.clear();
    },
  });
}
