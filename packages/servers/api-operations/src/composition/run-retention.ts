import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ApiOperationsError, isObject, shared, storageConfig } from "@spotultra/server-core";
import { runsConfig } from "../runs/config.js";
import { compositionConfig } from "./config.js";

const settings = compositionConfig.run_retention;

export async function finishedRunRetentionMs(userRoot?: string): Promise<number> {
  const fallback = runsConfig.limits.finished_run_ttl_ms;
  if (userRoot === undefined) return fallback;
  const path = join(userRoot, settings.filename);
  const invalid = () => new ApiOperationsError(settings.invalid.code, settings.invalid.message, { path });
  let value: unknown;
  try { value = JSON.parse(await readFile(path, shared.text.encoding as BufferEncoding)); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === storageConfig.files.missing_error) return fallback;
    throw invalid();
  }
  if (!isObject(value) || Object.keys(value).length !== 1) throw invalid();
  const days = value[settings.days];
  if (days === settings.forever) return Number.POSITIVE_INFINITY;
  if (typeof days !== "number" || !Number.isFinite(days) || days < 0) throw invalid();
  return Math.ceil(days * settings.milliseconds_per_day);
}
