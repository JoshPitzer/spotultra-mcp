import { serviceWait } from "../shared/wait.js";
import { pattern } from "../shared/pattern.js";
import { lifecycleConfig } from "./config.js";
import { LifecycleError } from "./errors.js";
import { header } from "./headers.js";
import type { LifecycleLimits, LifecycleResponse, LifecycleServices } from "./types.js";

const { errors, patterns, timing } = lifecycleConfig;
const retryAfterSeconds = pattern(patterns.retry_after_seconds);

export function active(signal?: AbortSignal): void {
  if (signal?.aborted) throw new LifecycleError(errors.operation_aborted);
}

export async function pause(milliseconds: number, services: Pick<LifecycleServices, "signal" | "sleep">): Promise<void> {
  active(services.signal);
  try { await serviceWait(milliseconds, services.signal, services.sleep); }
  catch (error) { active(services.signal); throw error; }
  active(services.signal);
}

export function statedWait(response: LifecycleResponse, limits: LifecycleLimits, name: string): number {
  const text = header(response, name);
  const stated = text !== undefined && retryAfterSeconds.test(text) ? Number(text) * timing.milliseconds_per_second : limits.default_delay_ms;
  return Number.isSafeInteger(stated) ? Math.max(limits.min_delay_ms, stated) : limits.default_delay_ms;
}

export function statedThrottle(status: number, text: string | undefined): number | undefined {
  if (status !== timing.throttled_status || typeof text !== "string" || !retryAfterSeconds.test(text)) return undefined;
  const wait = Number(text) * timing.milliseconds_per_second;
  return Number.isSafeInteger(wait) ? wait : undefined;
}

export function delay(response: LifecycleResponse, limits: LifecycleLimits, name: string): number {
  const text = header(response, name);
  if (text === undefined || !retryAfterSeconds.test(text)) return limits.default_delay_ms;
  const milliseconds = Number(text) * timing.milliseconds_per_second;
  if (!Number.isSafeInteger(milliseconds)) return limits.default_delay_ms;
  return Math.max(limits.min_delay_ms, milliseconds);
}
