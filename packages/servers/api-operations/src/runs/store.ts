import { randomHex } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { RecordOrigin, RecordToken, RunState } from "./types.js";

const { limits } = runsConfig;

interface Held<T> {
  readonly value: T;
  readonly owner: string;
  expires: number;
}

class Bounded<T> {
  private readonly entries = new Map<string, Held<T>>();

  constructor(private readonly ttl: number, private readonly max: number, private readonly now: () => number) {}

  private prune(): void {
    const time = this.now();
    for (const [key, entry] of this.entries) if (entry.expires <= time) this.entries.delete(key);
    while (this.entries.size >= this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  put(key: string, value: T, owner: string): void {
    this.prune();
    this.entries.set(key, { value, owner, expires: this.now() + this.ttl });
  }

  get(key: string, owner: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined || entry.owner !== owner || entry.expires <= this.now()) return undefined;
    entry.expires = this.now() + this.ttl;
    return entry.value;
  }

  clear(): void {
    this.entries.clear();
  }
}

export interface RunStore {
  readonly origins: WeakMap<object, RecordOrigin>;
  create(owner: string, build: (id: string) => RunState): RunState;
  run(id: string, owner: string): RunState | undefined;
  token(value: RecordToken, owner: string): string;
  resolve(key: string, owner: string): RecordToken | undefined;
  clear(): void;
}

export function createRunStore(now: () => number = Date.now): RunStore {
  const runs = new Bounded<RunState>(limits.run_ttl_ms, limits.max_runs, now);
  const tokens = new Bounded<RecordToken>(limits.token_ttl_ms, limits.max_tokens, now);
  return Object.freeze({
    origins: new WeakMap<object, RecordOrigin>(),
    create(owner: string, build: (id: string) => RunState): RunState {
      const id = randomHex(limits.random_bytes);
      const state = build(id);
      runs.put(id, state, owner);
      return state;
    },
    run: (id: string, owner: string) => runs.get(id, owner),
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
