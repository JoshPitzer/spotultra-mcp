import { ApiOperationsError, isObject, randomHex, type JsonObject } from "@spotultra/server-core";
import { parseSubject, runFolder, type Subject } from "../layout/paths.js";
import type { CallEnvironment } from "../operations/call.js";
import { outcomesConfig } from "../outcomes/config.js";
import { readOutcome, writeOutcome, type Entry, type Outcome, type SubjectLocks } from "../outcomes/store.js";
import { errors, refuse, stepError, type StepError } from "../shared/errors.js";
import type { WorkRegistry } from "./registry.js";

const statuses = outcomesConfig.statuses;

export interface Environment extends CallEnvironment {
  readonly catalog: string;
  readonly locks: SubjectLocks;
  readonly registry: WorkRegistry;
}

export interface Final {
  readonly status: string;
  readonly values?: JsonObject;
  readonly error?: StepError;
}

export interface StepContext {
  readonly environment: Environment;
  readonly subject: Subject | undefined;
  readonly run_id: string;
  readonly step: number;
  readonly tool: string;
  readonly args: JsonObject;
  readonly files: string[];
  handle(): JsonObject;
  record(handle: JsonObject): Promise<void>;
}

export type Work = (context: StepContext) => Promise<Final>;
export interface Resume {
  readonly resume: Work;
}

export type Settle = (context: StepContext) => Promise<Final | Resume>;

export interface ToolWork {
  readonly work: Work;
  readonly settle?: Settle;
  readonly reads: boolean;
}

export interface ToolDefinition {
  readonly key: string;
  readonly name: string;
  readonly status_tool?: string;
}

export class StepFailure extends Error {
  constructor(readonly final: Final) {
    super(final.error?.message);
  }
}

const controls = outcomesConfig.controls;
const controlNames: readonly string[] = Object.values(controls);

export function ownArguments(request: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(request).filter(([key]) => !controlNames.includes(key)));
}

function stepNumber(value: unknown): number {
  if (value === undefined) return outcomesConfig.default_step;
  if (typeof value !== "number" || !Number.isInteger(value) || value < outcomesConfig.default_step) refuse(errors.input_invalid, controls.step);
  return value;
}

function text(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) refuse(errors.input_invalid, name);
  return value;
}

export function failed(error: StepError, values: JsonObject = {}): Final {
  return { status: statuses.failed, error, values };
}

export function completed(values: JsonObject = {}): Final {
  return { status: statuses.completed, values };
}

export function uncertain(error: StepError): Final {
  return { status: statuses.uncertain, error };
}

function errorOf(error: unknown): StepError {
  if (error instanceof StepFailure && error.final.error !== undefined) return error.final.error;
  if (error instanceof ApiOperationsError) return { code: error.code, message: error.message };
  return stepError(errors.unavailable);
}

function finalOf(error: unknown): Final {
  return error instanceof StepFailure ? error.final : failed(errorOf(error));
}

export function replyOf(runId: string, step: number, entry: Omit<Entry, "tool">): JsonObject {
  return {
    run_id: runId,
    step,
    status: entry.status,
    files: [...entry.files],
    values: entry.values,
    handle: entry.handle,
    ...(entry.status_tool === undefined ? {} : { status_tool: entry.status_tool, wait_seconds: entry.wait_seconds ?? outcomesConfig.wait_seconds }),
    ...(entry.error === undefined ? {} : { error: entry.error }),
  };
}

function refusal(runId: string | undefined, step: number, error: StepError): JsonObject {
  return { ...(runId === undefined ? {} : { run_id: runId }), step, status: statuses.failed, files: [], values: {}, handle: {}, error };
}

function context(environment: Environment, subject: Subject | undefined, runId: string, step: number, tool: string, args: JsonObject, handle: JsonObject): StepContext {
  let current = handle;
  const files: string[] = [];
  return {
    environment, subject, run_id: runId, step, tool, args, files,
    handle: () => current,
    async record(update) {
      current = { ...current, ...update };
      if (subject === undefined) return;
      const recorded = current;
      await environment.locks.hold(subject, async () => {
        const outcome = await readOutcome(environment.downloads, subject);
        const entry = outcome?.steps[String(step)];
        if (outcome === undefined || outcome.run_id !== runId || entry === undefined || entry.tool !== tool) return;
        await writeOutcome(environment.downloads, subject, { ...outcome, steps: { ...outcome.steps, [String(step)]: { ...entry, handle: recorded } } });
      });
    },
  };
}

async function settleEntry(step: StepContext, final: Final): Promise<void> {
  const subject = step.subject;
  if (subject === undefined) return;
  await step.environment.locks.hold(subject, async () => {
    const outcome = await readOutcome(step.environment.downloads, subject);
    const entry = outcome?.steps[String(step.step)];
    if (outcome === undefined || outcome.run_id !== step.run_id || entry === undefined || entry.tool !== step.tool) return;
    const settled: Entry = { tool: step.tool, status: final.status, files: [...step.files], values: final.values ?? {}, handle: step.handle(), ...(final.error === undefined ? {} : { error: final.error }) };
    await writeOutcome(step.environment.downloads, subject, { ...outcome, steps: { ...outcome.steps, [String(step.step)]: settled } });
  });
}

function launch(step: StepContext, work: Work): Promise<void> {
  return step.environment.registry.add(step.subject!, step.step, async () => {
    let final: Final;
    try { final = await work(step); } catch (error) { final = finalOf(error); }
    await settleEntry(step, final);
  });
}

function heldRunning(environment: Environment, subject: Subject, outcome: Outcome): boolean {
  return Object.entries(outcome.steps).some(([number, entry]) => entry.status === statuses.running && environment.registry.holds(subject, Number(number)));
}

async function inline(environment: Environment, tool: ToolDefinition, args: JsonObject, step: number, work: ToolWork): Promise<JsonObject> {
  const runId = randomHex(outcomesConfig.run_id_bytes);
  const running = context(environment, undefined, runId, step, tool.key, args, {});
  let final: Final;
  try { final = await work.work(running); } catch (error) { final = finalOf(error); }
  return { run_id: runId, step, status: final.status, files: [...running.files], values: final.values ?? {}, ...(final.error === undefined ? {} : { error: final.error }) };
}

export async function begin(environment: Environment, tool: ToolDefinition, request: JsonObject, work: ToolWork, handle: (args: JsonObject) => JsonObject): Promise<JsonObject> {
  const args = ownArguments(request);
  const step = stepNumber(request.step);
  const runId = text(request.run_id, controls.run_id);
  const startToken = text(request.start_token, controls.start_token);
  if (request.subject === undefined) return inline(environment, tool, args, step, work);
  const subject = parseSubject(request.subject, controls.subject);
  return environment.locks.hold(subject, async () => {
    const current = await readOutcome(environment.downloads, subject);
    let outcome: Outcome;
    if (runId !== undefined) {
      if (current === undefined || current.run_id !== runId) return refusal(runId, step, stepError(errors.run_unknown));
      outcome = current;
    } else if (startToken !== undefined && current !== undefined && current.start_token === startToken) outcome = current;
    else if (current !== undefined && heldRunning(environment, subject, current)) return refusal(current.run_id, step, stepError(errors.run_in_progress));
    else {
      outcome = { run_id: randomHex(outcomesConfig.run_id_bytes), ...(startToken === undefined ? {} : { start_token: startToken }), steps: {} };
      await environment.downloads.remove(runFolder(subject));
      await writeOutcome(environment.downloads, subject, outcome);
    }
    if (outcome.steps[String(step)] !== undefined) return refusal(outcome.run_id, step, stepError(errors.step_already_done));
    const entry: Entry = { tool: tool.key, status: statuses.running, files: [], values: {}, handle: handle(args), status_tool: tool.status_tool!, wait_seconds: outcomesConfig.wait_seconds };
    await writeOutcome(environment.downloads, subject, { ...outcome, steps: { ...outcome.steps, [String(step)]: entry } });
    void launch(context(environment, subject, outcome.run_id, step, tool.key, args, entry.handle), work.work);
    return replyOf(outcome.run_id, step, entry);
  });
}

export async function status(environment: Environment, request: JsonObject, reported: ReadonlySet<string>, works: ReadonlyMap<string, ToolWork>, argumentsOf: (entry: Entry) => JsonObject): Promise<JsonObject> {
  const step = stepNumber(request.step);
  const runId = text(request.run_id, controls.run_id);
  const subject = parseSubject(request.subject, controls.subject);
  const found = await environment.locks.hold(subject, async (): Promise<{ readonly reply: JsonObject } | { readonly entry: Entry; readonly run_id: string }> => {
    const outcome = await readOutcome(environment.downloads, subject);
    if (outcome === undefined || outcome.run_id !== runId) return { reply: refusal(runId, step, stepError(errors.run_unknown)) };
    const entry = outcome.steps[String(step)];
    if (entry === undefined || !reported.has(entry.tool)) return { reply: refusal(outcome.run_id, step, stepError(errors.step_not_started)) };
    if (entry.status !== statuses.running || environment.registry.holds(subject, step)) return { reply: replyOf(outcome.run_id, step, entry) };
    return { entry, run_id: outcome.run_id };
  });
  if ("reply" in found) return found.reply;
  const { entry } = found;
  const work = works.get(entry.tool);
  if (work === undefined) return replyOf(found.run_id, step, entry);
  const interrupted = context(environment, subject, found.run_id, step, entry.tool, argumentsOf(entry), entry.handle);
  if (work.reads) {
    void launch(interrupted, work.work);
    return replyOf(found.run_id, step, entry);
  }
  await environment.registry.add(subject, step, async () => {
    let final: Final | Resume;
    try { final = work.settle === undefined ? uncertain(stepError(errors.work_interrupted)) : await work.settle(interrupted); }
    catch { final = uncertain(stepError(errors.work_interrupted)); }
    if ("resume" in final) void launch(interrupted, final.resume);
    else await settleEntry(interrupted, final);
  });
  return environment.locks.hold(subject, async () => {
    const outcome = await readOutcome(environment.downloads, subject);
    const current = outcome?.steps[String(step)];
    return current === undefined ? refusal(found.run_id, step, stepError(errors.step_not_started)) : replyOf(found.run_id, step, current);
  });
}

export function requireSubject(step: StepContext): Subject {
  if (step.subject === undefined) refuse(errors.subject_required);
  return step.subject;
}

export function isRecord(value: unknown): value is JsonObject {
  return isObject(value);
}
