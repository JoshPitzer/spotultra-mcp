interface Held {
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

export class WorkRegistry {
  private readonly held = new Map<string, Held>();

  holds(key: string): boolean {
    return this.held.has(key);
  }

  done(key: string): Promise<void> | undefined {
    return this.held.get(key)?.done.catch(() => undefined);
  }

  add(key: string, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const controller = new AbortController();
    const done: Promise<void> = Promise.resolve().then(() => work(controller.signal)).finally(() => { if (this.held.get(key)?.done === done) this.held.delete(key); });
    this.held.set(key, { controller, done });
    void done.catch(() => undefined);
    return done;
  }

  async abort(key: string, reason?: unknown): Promise<void> {
    const held = this.held.get(key);
    if (held === undefined) return;
    held.controller.abort(reason);
    await held.done.catch(() => undefined);
  }

  abortAll(reason?: unknown): void {
    for (const held of this.held.values()) held.controller.abort(reason);
  }

  async idle(): Promise<void> {
    await Promise.allSettled([...this.held.values()].map((held) => held.done));
  }
}
