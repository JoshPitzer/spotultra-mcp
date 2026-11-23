import { readFile } from "node:fs/promises";
import { isObject, type JsonObject, type ReplacingWriter } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { outcomeFile, subjectKey, type Subject } from "../layout/paths.js";
import type { StepError } from "../shared/errors.js";

export interface Entry {
  readonly tool: string;
  readonly status: string;
  readonly answers: readonly string[];
  readonly values: JsonObject;
  readonly handle: JsonObject;
  readonly status_tool?: string;
  readonly wait_seconds?: number;
  readonly error?: StepError;
  readonly unread_reply?: JsonObject;
}

export interface Outcome {
  readonly run_id: string;
  readonly start_token?: string;
  readonly steps: Readonly<Record<string, Entry>>;
}

const encoding = layoutConfig.encoding as BufferEncoding;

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

export async function readOutcome(downloads: ReplacingWriter, subject: Subject): Promise<Outcome | undefined> {
  let text: string;
  try { text = await readFile(downloads.path(outcomeFile(subject)), encoding); }
  catch { return undefined; }
  const value: unknown = JSON.parse(text);
  if (!isObject(value) || typeof value.run_id !== "string" || !isObject(value.steps)) return undefined;
  return value as unknown as Outcome;
}

export async function writeOutcome(downloads: ReplacingWriter, subject: Subject, outcome: Outcome): Promise<void> {
  await downloads.write(outcomeFile(subject), JSON.stringify(outcome, null, layoutConfig.indent));
}
