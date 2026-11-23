import { readFile } from "node:fs/promises";
import { isObject, type JsonObject, type JsonValue, type ReplacingWriter } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { answerKey, relativePath, stepFolder, type Subject } from "../layout/paths.js";
import { errors, refuse } from "../shared/errors.js";
import type { StepContext } from "./steps.js";

export type Answer = { readonly answer: unknown } | { readonly error: string; readonly error_code?: string | null };

type AnswerRecord = Answer & {
  readonly run_id: string;
  readonly seconds?: number;
};

export async function fileAnswer(step: StepContext, inStep: readonly string[], place: readonly string[], answer: Answer, seconds?: number): Promise<void> {
  const record = { run_id: step.run_id, ...answer, ...(seconds === undefined ? {} : { seconds }) } satisfies AnswerRecord;
  const text = JSON.stringify(record, null, layoutConfig.indent);
  const downloads = step.environment.downloads;
  if (step.subject !== undefined) await downloads.write([...stepFolder(step.subject, step.step), ...inStep], text);
  await downloads.write(place, text);
  step.answers[answerKey(inStep)] = record as JsonObject;
}

export async function storedAnswers(downloads: ReplacingWriter, subject: Subject, step: number, keys: unknown): Promise<JsonObject> {
  const found: Record<string, JsonValue> = {};
  if (!Array.isArray(keys)) return found;
  for (const key of keys) {
    if (typeof key !== "string") continue;
    let value: unknown;
    try { value = JSON.parse(await readFile(downloads.path([...stepFolder(subject, step), ...relativePath(key)]), layoutConfig.encoding as BufferEncoding)); }
    catch { continue; }
    if (isObject(value)) found[key] = value;
  }
  return found;
}

export function textOf(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) refuse(errors.input_invalid, name);
  return value;
}

export function valuesOf(entries: Readonly<Record<string, JsonValue | undefined>>): JsonObject {
  return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined));
}
