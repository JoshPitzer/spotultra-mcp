import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { requestFile, stepFolder } from "../layout/paths.js";
import { errors, refuse } from "../shared/errors.js";
import { requireSubject, type StepContext } from "./steps.js";

export type Answer = { readonly answer: unknown } | { readonly error: string };

function listFile(step: StepContext, path: string): void {
  if (!step.files.includes(path)) step.files.push(path);
}

export async function fileAnswer(step: StepContext, inStep: readonly string[], place: readonly string[], answer: Answer, seconds?: number): Promise<void> {
  const text = JSON.stringify({ run_id: step.run_id, ...answer, ...(seconds === undefined ? {} : { seconds }) }, null, layoutConfig.indent);
  const downloads = step.environment.downloads;
  if (step.subject !== undefined) listFile(step, await downloads.write([...stepFolder(step.subject, step.step), ...inStep], text));
  const placed = await downloads.write(place, text);
  if (step.subject === undefined) listFile(step, placed);
}

export async function readRequest(step: StepContext): Promise<JsonObject> {
  const subject = requireSubject(step);
  const location = requestFile(subject, step.step, step.tool);
  const path = join(step.environment.catalog, ...location);
  let value: unknown;
  try { value = JSON.parse(await readFile(path, layoutConfig.encoding as BufferEncoding)); }
  catch { refuse(errors.request_invalid, path); }
  if (!isObject(value)) refuse(errors.request_invalid, path);
  return value;
}

export function textOf(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) refuse(errors.input_invalid, name);
  return value;
}

export function valuesOf(entries: Readonly<Record<string, JsonValue | undefined>>): JsonObject {
  return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined));
}
