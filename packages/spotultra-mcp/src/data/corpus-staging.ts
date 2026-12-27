import { randomBytes } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CorpusSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { CorpusRefusal, filesystemFailure } from "./corpus-errors.js";

const { stages } = dataConfig.corpus;

interface CorpusStaging {
  readonly path: string;
  enter(stage: string): void;
}

export async function withStaging<T>(settings: CorpusSettings, target: string, work: (staging: CorpusStaging) => Promise<T>): Promise<T> {
  const path = join(dirname(target), settings.staging_prefix + randomBytes(settings.staging_bytes).toString(settings.staging_encoding as BufferEncoding));
  const paths = { staging_path: path, target_path: target };
  let stage = stages.download;
  let outcome: { readonly value: T } | undefined;
  let primary: unknown;
  try {
    await mkdir(path);
    outcome = { value: await work({ path, enter: (next) => { stage = next; } }) };
  } catch (error) {
    primary = filesystemFailure(error, stage, paths) ?? error;
  }
  try { await rm(path, { recursive: true, force: true }); }
  catch (error) {
    const cleanup = filesystemFailure(error, stages.cleanup, paths);
    if (outcome !== undefined) throw cleanup ?? error;
    if (primary instanceof CorpusRefusal && cleanup !== undefined) primary = primary.withDetails({ ...primary.details, cleanup_error: cleanup.details });
  }
  if (outcome === undefined) throw primary;
  return outcome.value;
}
