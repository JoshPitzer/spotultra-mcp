import { ApiOperationsError, randomHex } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { RecordOrigin, RecordToken, RunState } from "./types.js";

const { errors, limits } = runsConfig;

interface Held<T> {
  readonly value: T;
  readonly owner: string;
  expires: number;
}

class Bounded<T> {
  private readonly entries = new Map<string, Held<T>>();

  constructor(private readonly ttl: number, private readonly max: number, private readonly now: () => number, private readonly working: (value: T) => boolean, private readonly renewed: boolean, private readonly dropped: (key: string) => void) {}

  private drop(key: string): void {
    this.entries.delete(key);
    this.dropped(key);
  }

  private live(entry: Held<T>): boolean {
    return this.working(entry.value) || entry.expires > this.now();
  }

  private prune(): boolean {
    for (const [key, entry] of this.entries) if (!this.live(entry)) this.drop(key);
    for (const [key, entry] of this.entries) {
      if (this.entries.size < this.max) break;
      if (!this.working(entry.value)) this.drop(key);
    }
    return this.entries.size < this.max;
  }

  put(key: string, value: T, owner: string): boolean {
    if (!this.prune()) return false;
    this.entries.set(key, { value, owner, expires: this.now() + this.ttl });
    return true;
  }

  get(key: string, owner: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined || entry.owner !== owner || !this.live(entry)) return undefined;
    if (this.renewed) entry.expires = this.now() + this.ttl;
    return entry.value;
  }

  renew(key: string): void {
    const entry = this.entries.get(key);
    if (entry !== undefined) entry.expires = this.now() + this.ttl;
  }

  find(owner: string, matches: (value: T) => boolean): T | undefined {
    for (const entry of this.entries.values()) if (entry.owner === owner && this.live(entry) && matches(entry.value)) return entry.value;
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
  started(owner: string, startToken: string): RunState | undefined;
  stopped(id: string): void;
  token(value: RecordToken, owner: string): string;
  resolve(key: string, owner: string): RecordToken | undefined;
  clear(): void;
}

export function createRunStore(now: () => number = Date.now, dropped: (id: string) => void = () => undefined): RunStore {
  const runs = new Bounded<RunState>(limits.run_ttl_ms, limits.max_runs, now, (run) => run.busy, false, dropped);
  const tokens = new Bounded<RecordToken>(limits.token_ttl_ms, limits.max_tokens, now, () => false, true, () => undefined);
  return Object.freeze({
    origins: new WeakMap<object, RecordOrigin>(),
    create(owner: string, build: (id: string) => RunState): RunState {
      const id = randomHex(limits.random_bytes);
      const state = build(id);
      if (!runs.put(id, state, owner)) throw new ApiOperationsError(errors.runs_full.code, errors.runs_full.message);
      return state;
    },
    run: (id: string, owner: string) => runs.get(id, owner),
    started: (owner: string, startToken: string) => runs.find(owner, (run) => run.start_token === startToken),
    stopped: (id: string) => runs.renew(id),
    token(value: RecordToken, owner: string): string {
      const key = randomHex(limits.random_bytes);
      tokens.put(key, value, owner);
      return key;
    },
    resolve: (key: string, owner: string) => tokens.get(key, owner),
    clear(): void {
      runs.clear();
      tokens.clear();
    },
  });
}
