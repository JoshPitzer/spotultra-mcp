import { subjectKey, type Subject } from "../layout/paths.js";

export class SubjectLocks {
  private readonly tails = new Map<string, Promise<void>>();

  async hold<T>(subject: Subject, work: () => Promise<T>): Promise<T> {
    const key = subjectKey(subject);
    const before = this.tails.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const tail = before.then(() => held);
    this.tails.set(key, tail);
    await before;
    try { return await work(); }
    finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
