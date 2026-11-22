import { subjectKey, type Subject } from "../layout/paths.js";

export class WorkRegistry {
  private readonly held = new Map<string, Promise<void>>();

  private key(subject: Subject, step: number): string {
    return JSON.stringify([subjectKey(subject), step]);
  }

  holds(subject: Subject, step: number): boolean {
    return this.held.has(this.key(subject, step));
  }

  add(subject: Subject, step: number, work: () => Promise<void>): Promise<void> {
    const key = this.key(subject, step);
    const running = Promise.resolve().then(work).finally(() => { if (this.held.get(key) === running) this.held.delete(key); });
    this.held.set(key, running);
    void running.catch(() => undefined);
    return running;
  }

  async idle(): Promise<void> {
    await Promise.allSettled([...this.held.values()]);
  }
}
