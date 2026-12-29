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

function statedMilliseconds(text: string | undefined): number | undefined {
  return typeof text === "string" && retryAfterSeconds.test(text) ? Number(text) * timing.milliseconds_per_second : undefined;
}

export function statedWait(response: LifecycleResponse, limits: LifecycleLimits, name: string): number {
  const stated = statedMilliseconds(header(response, name)) ?? limits.default_delay_ms;
  return Number.isSafeInteger(stated) ? Math.max(limits.min_delay_ms, stated) : limits.default_delay_ms;
}

export function statedThrottle(status: number, text: string | undefined): number | undefined {
  const wait = status === timing.throttled_status ? statedMilliseconds(text) : undefined;
  return Number.isSafeInteger(wait) ? wait : undefined;
}

export function delay(response: LifecycleResponse, limits: LifecycleLimits, name: string): number {
  const milliseconds = statedMilliseconds(header(response, name));
  if (milliseconds === undefined || !Number.isSafeInteger(milliseconds)) return limits.default_delay_ms;
  return Math.max(limits.min_delay_ms, milliseconds);
}
