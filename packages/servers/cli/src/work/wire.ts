import type { JsonObject } from "@spotultra/server-core";
import { parseSubject } from "../layout/paths.js";
import { outcomesConfig } from "../outcomes/config.js";
import type { Entry } from "../outcomes/store.js";
import { errors, refuse, type StepError } from "../shared/errors.js";
import { workConfig } from "./config.js";

export interface Final {
  readonly status: string;
  readonly values?: JsonObject;
  readonly error?: StepError;
}

const statuses = outcomesConfig.statuses;

const controls = workConfig.controls;
const controlNames: readonly string[] = Object.values(controls);

export function ownArguments(request: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(request).filter(([key]) => !controlNames.includes(key)));
}

function stepNumber(value: unknown): number {
  if (value === undefined) return workConfig.default_step;
  if (typeof value !== "number" || !Number.isInteger(value) || value < workConfig.default_step) refuse(errors.input_invalid, controls.step);
  return value;
}

function holdSeconds(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const bounds = workConfig.hold_seconds;
  if (typeof value !== "number" || !Number.isInteger(value) || value < bounds.minimum) refuse(errors.input_invalid, controls.hold_seconds);
  return value;
}

function text(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) refuse(errors.input_invalid, name);
  return value;
}

export function beginRequest(request: JsonObject) {
  const args = ownArguments(request);
  const step = stepNumber(request[controls.step]);
  const runId = text(request[controls.run_id], controls.run_id);
  const startToken = text(request[controls.start_token], controls.start_token);
  const subject = request[controls.subject] === undefined ? undefined : parseSubject(request[controls.subject], controls.subject);
  return { args, step, runId, startToken, subject };
}

export function statusRequest(request: JsonObject) {
  const step = stepNumber(request[controls.step]);
  const runId = text(request[controls.run_id], controls.run_id);
  const subject = parseSubject(request[controls.subject], controls.subject);
  const hold = holdSeconds(request[controls.hold_seconds]);
  return { step, runId, subject, hold };
}

interface StepReply {
  readonly run_id?: string;
  readonly step: number;
  readonly status: string;
  readonly files: readonly string[];
  readonly values: JsonObject;
  readonly handle?: JsonObject;
  readonly status_tool?: string;
  readonly wait_seconds?: number;
  readonly error?: StepError;
  readonly unread_reply?: JsonObject;
}

export function replyOf(runId: string, step: number, entry: Omit<Entry, "tool">): JsonObject {
  return {
    run_id: runId,
    step,
    status: entry.status,
    files: [...entry.files],
    values: entry.values,
    handle: entry.handle,
    ...(entry.status_tool === undefined ? {} : { status_tool: entry.status_tool, wait_seconds: entry.wait_seconds ?? workConfig.wait_seconds }),
    ...(entry.error === undefined ? {} : { error: entry.error }),
    ...(entry.unread_reply === undefined ? {} : { unread_reply: entry.unread_reply }),
  } satisfies StepReply;
}

export function refusal(runId: string | undefined, step: number, error: StepError): JsonObject {
  return { ...(runId === undefined ? {} : { run_id: runId }), step, status: statuses.failed, files: [], values: {}, handle: {}, error } satisfies StepReply;
}

export function inlineReply(runId: string, step: number, files: readonly string[], final: Final): JsonObject {
  return { run_id: runId, step, status: final.status, files: [...files], values: final.values ?? {}, ...(final.error === undefined ? {} : { error: final.error }) } satisfies StepReply;
}
