import { lstat, rename } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { dataConfig } from "./config.js";

export async function promoteCorpus(source: string, target: string, options: {
  readonly platform?: NodeJS.Platform;
  readonly move?: typeof rename;
  readonly wait?: (milliseconds: number) => Promise<unknown>;
} = {}): Promise<void> {
  const policy = dataConfig.corpus.rename_retry;
  const move = options.move ?? rename;
  const wait = options.wait ?? setTimeout;
  const windows = (options.platform ?? process.platform) === policy.platform;
  let attempt = 0;
  for (;;) {
    try {
      await lstat(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== policy.missing) throw error;
      try { await move(source, target); return; }
      catch (failure) {
        const code = (failure as NodeJS.ErrnoException).code;
        const delay = policy.delays_ms[attempt];
        if (!windows || !policy.codes.includes(String(code)) || delay === undefined) throw failure;
        attempt += 1;
        await wait(delay);
        continue;
      }
    }
    throw Object.assign(new Error(), { code: policy.exists, syscall: policy.operation });
  }
}
