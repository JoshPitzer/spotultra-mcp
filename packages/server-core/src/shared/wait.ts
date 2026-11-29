import { setTimeout } from "node:timers/promises";
import { shared } from "./config.js";

const timer = (ms: number, signal?: AbortSignal): Promise<void> => setTimeout(ms, undefined, signal ? { signal } : {});

export async function serviceWait(milliseconds: number, signal?: AbortSignal, sleep = timer): Promise<void> {
  let remaining = milliseconds;
  do {
    signal?.throwIfAborted();
    const interval = Math.min(remaining, shared.formats.int32.maximum);
    await sleep(interval, signal);
    remaining -= interval;
  } while (remaining > 0);
}
