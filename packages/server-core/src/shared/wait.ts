import { setTimeout } from "node:timers/promises";
import { shared } from "./config.js";

export type Sleep = (milliseconds: number, signal?: AbortSignal) => Promise<void>;

export const defaultSleep: Sleep = async (milliseconds, signal) => {
  await setTimeout(milliseconds, undefined, signal ? { signal } : {});
};

export async function serviceWait(milliseconds: number, signal?: AbortSignal, sleep = defaultSleep): Promise<void> {
  let remaining = milliseconds;
  do {
    signal?.throwIfAborted();
    const interval = Math.min(remaining, shared.formats.int32.maximum);
    await sleep(interval, signal);
    remaining -= interval;
  } while (remaining > 0);
}
