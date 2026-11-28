import { ApiOperationsError, randomHex } from "@spotultra/server-core";
import { runLifetime } from "./codes.js";
import { runsConfig } from "./config.js";
import type { RecordOrigin, RecordToken, RunState } from "./types.js";

const { errors, limits } = runsConfig;

interface Held<T> {
  value: T | undefined;
  readonly owner: string;
  readonly tag?: string;
  expires: number;
}

class Bounded<T> {
  private readonly entries = new Map<string, Held<T>>();

  constructor(private readonly ttl: (value: T) => number, private readonly max: number, private readonly now: () => number, private readonly working: (value: T) => boolean, private readonly renewed: boolean, private readonly dropped: (key: string) => void) {}

  private drop(key: string): void {
    this.entries.delete(key);
    this.dropped(key);
  }

  private busy(entry: Held<T>): boolean {
    return entry.value !== undefined && this.working(entry.value);
  }

  private live(entry: Held<T>): boolean {
    return this.busy(entry) || entry.expires > this.now();
  }

  private prune(): boolean {
    for (const [key, entry] of this.entries) if (!this.live(entry)) this.drop(key);
    for (const [key, entry] of this.entries) {
      if (this.entries.size < this.max) break;
      if (!this.busy(entry)) this.drop(key);
    }
    return this.entries.size < this.max;
  }

  put(key: string, value: T, owner: string, tag?: string): boolean {
    const held = this.entries.get(key);
    if (held !== undefined) {
      held.value = value;
      held.expires = this.now() + this.ttl(value);
      return true;
    }
    if (!this.prune()) return false;
    this.entries.set(key, { value, owner, ...(tag === undefined ? {} : { tag }), expires: this.now() + this.ttl(value) });
    return true;
  }

  know(key: string, owner: string, expires: number, tag?: string): void {
    if (!this.entries.has(key)) this.entries.set(key, { value: undefined, owner, ...(tag === undefined ? {} : { tag }), expires });
  }

  expire(key: string, expires: number): void {
    const entry = this.entries.get(key);
    if (entry !== undefined) entry.expires = expires;
  }

  get(key: string, owner: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined || entry.owner !== owner || !this.live(entry)) return undefined;
    if (this.renewed && entry.value !== undefined) entry.expires = this.now() + this.ttl(entry.value);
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
  }
}

export interface RunStore {
  readonly origins: WeakMap<object, RecordOrigin>;
  create(owner: string, build: (id: string) => RunState): RunState;
  run(id: string, owner: string): RunState | undefined;
  started(owner: string, startToken: string): string | undefined;
  stopped(id: string): void;
  known(id: string, owner: string, expires: number, startToken?: string): void;
  adopt(run: RunState, expires: number): void;
  token(value: RecordToken, owner: string): string;
  keep(key: string, value: RecordToken, owner: string): void;
  resolve(key: string, owner: string): RecordToken | undefined;
  clear(): void;
}

export function createRunStore(now: () => number = Date.now, dropped: (id: string) => void = () => undefined): RunStore {
  const runs = new Bounded<RunState>((run) => runLifetime(run.status), limits.max_runs, now, (run) => run.busy, false, dropped);
  const tokens = new Bounded<RecordToken>(() => limits.token_ttl_ms, limits.max_tokens, now, () => false, true, () => undefined);
  return Object.freeze({
    origins: new WeakMap<object, RecordOrigin>(),
    create(owner: string, build: (id: string) => RunState): RunState {
      const id = randomHex(limits.random_bytes);
      const state = build(id);
      if (!runs.put(id, state, owner, state.start_token)) throw new ApiOperationsError(errors.runs_full.code, errors.runs_full.message);
      return state;
    },
    run: (id: string, owner: string) => runs.get(id, owner),
    started: (owner: string, startToken: string) => runs.tagged(owner, startToken),
    stopped: (id: string) => runs.renew(id),
    known: (id: string, owner: string, expires: number, startToken?: string) => runs.know(id, owner, expires, startToken),
    adopt(run: RunState, expires: number): void {
      if (!runs.put(run.id, run, run.owner, run.start_token)) throw new ApiOperationsError(errors.runs_full.code, errors.runs_full.message);
      runs.expire(run.id, expires);
    },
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
