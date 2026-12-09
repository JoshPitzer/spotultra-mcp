import { WorkRegistry } from "@spotultra/server-core";

export class CliWorkLifetime extends WorkRegistry {
  private readonly pending = new Set<Promise<unknown>>();

  run<T>(work: () => Promise<T>): Promise<T> {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    this.pending.add(promise);
    const release = (): void => { this.pending.delete(promise); };
    void promise.then(release, release);
    try { resolve(work()); } catch (error) { reject(error); }
    return promise;
  }

  override add(key: string, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    return this.run(() => super.add(key, work));
  }

  async drain(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
}
