import { lstat, rename } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { missing } from "../configuration/json.js";
import { dataConfig } from "./config.js";

export async function promoteCorpus(source: string, target: string): Promise<void> {
  const policy = dataConfig.corpus.rename_retry;
  const move = rename;
  const wait = setTimeout;
  const windows = process.platform === policy.platform;
  let attempt = 0;
  for (;;) {
    try {
      await lstat(target);
    } catch (error) {
      if (!missing(error)) throw error;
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

export async function replaceCorpus(source: string, target: string, aside: string): Promise<void> {
  await promoteCorpus(target, aside);
  try { await promoteCorpus(source, target); }
  catch (error) {
    await promoteCorpus(aside, target);
    throw error;
  }
}
