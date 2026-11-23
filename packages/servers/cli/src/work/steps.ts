import { setTimeout as delay } from "node:timers/promises";
import { ApiOperationsError, isObject, randomHex, type JsonObject, type WorkRegistry } from "@spotultra/server-core";
import { storedAnswers } from "./answers.js";
import { parseSubject, runFolder, subjectKey, type Subject } from "../layout/paths.js";
import { ReplyUnread, type CallEnvironment } from "../operations/call.js";
import { outcomesConfig } from "../outcomes/config.js";
import { readOutcome, writeOutcome, type Entry, type Outcome, type SubjectLocks } from "../outcomes/store.js";
import { errors, refuse, stepError, type StepError } from "../shared/errors.js";

const statuses = outcomesConfig.statuses;

export interface Environment extends CallEnvironment {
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
  readonly answers: Record<string, JsonObject>;
  handle(): JsonObject;
  record(handle: JsonObject): Promise<void>;
}

export type Work = (context: StepContext) => Promise<Final>;
export interface Resume {
  readonly resume: Work;
}

export interface Ends {
  readonly not_made: StepError;
  readonly unknown: StepError;
  unseen(values: JsonObject, wait?: Resume): Final | Resume;
}

export type Settle = (context: StepContext, ends: Ends) => Promise<Final | Resume>;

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

function holdSeconds(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const bounds = outcomesConfig.hold_seconds;
  if (typeof value !== "number" || !Number.isInteger(value) || value < bounds.minimum || value > bounds.maximum) refuse(errors.input_invalid, controls.hold_seconds);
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

export function uncertain(error: StepError, values: JsonObject = {}): Final {
  return { status: statuses.uncertain, error, values };
}

function errorOf(error: unknown): StepError {
  if (error instanceof StepFailure && error.final.error !== undefined) return error.final.error;
  if (error instanceof ApiOperationsError) return { code: error.code, message: error.message };
  return stepError(errors.unavailable);
}

function finalOf(error: unknown): Final {
  return error instanceof StepFailure ? error.final : failed(errorOf(error));
}

interface StepReply {
  readonly run_id?: string;
  readonly step: number;
  readonly status: string;
  readonly answers: JsonObject;
  readonly values: JsonObject;
  readonly handle?: JsonObject;
  readonly status_tool?: string;
  readonly wait_seconds?: number;
  readonly error?: StepError;
  readonly unread_reply?: JsonObject;
}

async function replyOf(environment: Environment, subject: Subject, runId: string, step: number, entry: Omit<Entry, "tool">): Promise<JsonObject> {
  return {
    run_id: runId,
    step,
    status: entry.status,
    answers: await storedAnswers(environment.downloads, subject, step, entry.answers),
    values: entry.values,
    handle: entry.handle,
    ...(entry.status_tool === undefined ? {} : { status_tool: entry.status_tool, wait_seconds: entry.wait_seconds ?? outcomesConfig.wait_seconds }),
    ...(entry.error === undefined ? {} : { error: entry.error }),
    ...(entry.unread_reply === undefined ? {} : { unread_reply: entry.unread_reply }),
  } satisfies StepReply;
}

function refusal(runId: string | undefined, step: number, error: StepError): JsonObject {
  return { ...(runId === undefined ? {} : { run_id: runId }), step, status: statuses.failed, answers: {}, values: {}, handle: {}, error } satisfies StepReply;
}

async function amend(step: StepContext, change: (entry: Entry) => Entry): Promise<void> {
  const subject = step.subject;
  if (subject === undefined) return;
  await step.environment.locks.hold(subject, async () => {
    const outcome = await readOutcome(step.environment.downloads, subject);
    const entry = outcome?.steps[String(step.step)];
    if (outcome === undefined || outcome.run_id !== step.run_id || entry === undefined || entry.tool !== step.tool) return;
    await writeOutcome(step.environment.downloads, subject, { ...outcome, steps: { ...outcome.steps, [String(step.step)]: change(entry) } });
  });
}

function context(environment: Environment, subject: Subject | undefined, runId: string, step: number, tool: string, args: JsonObject, handle: JsonObject): StepContext {
  let current = handle;
  const answers: Record<string, JsonObject> = {};
  const made: StepContext = {
    environment, subject, run_id: runId, step, tool, args, answers,
    handle: () => current,
    async record(update) {
      current = { ...current, ...update };
      const recorded = current;
      await amend(made, (entry) => ({ ...entry, handle: recorded }));
    },
  };
  return made;
}

async function settleEntry(step: StepContext, final: Final): Promise<void> {
  await amend(step, (entry) => ({
    tool: step.tool, status: final.status, answers: Object.keys(step.answers), values: final.values ?? {}, handle: step.handle(),
    ...(final.error === undefined ? {} : { error: final.error }),
    ...(entry.unread_reply === undefined ? {} : { unread_reply: entry.unread_reply }),
  }));
}

function endsOf(reason: string, accepted: boolean): Ends {
  const notMade = stepError(errors.change_not_made, reason);
  const unknown = stepError(errors.work_interrupted, reason);
  return { not_made: notMade, unknown, unseen: (values, wait) => accepted ? wait ?? uncertain(unknown, values) : failed(notMade, values) };
}

async function check(step: StepContext, settle: Settle | undefined, ends: Ends): Promise<Final | Resume> {
  try { return settle === undefined ? uncertain(ends.unknown) : await settle(step, ends); }
  catch { return uncertain(ends.unknown); }
}

async function finalFrom(step: StepContext, work: Work, settle: Settle | undefined): Promise<Final> {
  try { return await work(step); }
  catch (error) {
    if (!(error instanceof ReplyUnread)) return finalOf(error);
    await amend(step, (entry) => ({ ...entry, unread_reply: error.reply }));
    const found = await check(step, settle, endsOf(errors.checked.reply_unread, true));
    return "resume" in found ? finalFrom(step, found.resume, settle) : found;
  }
}

function workKey(subject: Subject, step: number): string {
  return JSON.stringify([subjectKey(subject), step]);
}

function launch(step: StepContext, work: Work, settle?: Settle): Promise<void> {
  return step.environment.registry.add(workKey(step.subject!, step.step), async () => {
    await settleEntry(step, await finalFrom(step, work, settle));
  });
}

function heldRunning(environment: Environment, subject: Subject, outcome: Outcome): boolean {
  return Object.entries(outcome.steps).some(([number, entry]) => entry.status === statuses.running && environment.registry.holds(workKey(subject, Number(number))));
}

async function inline(environment: Environment, tool: ToolDefinition, args: JsonObject, step: number, work: ToolWork): Promise<JsonObject> {
  const runId = randomHex(outcomesConfig.run_id_bytes);
  const running = context(environment, undefined, runId, step, tool.key, args, {});
  let final: Final;
  try { final = await work.work(running); } catch (error) { final = finalOf(error); }
  return { run_id: runId, step, status: final.status, answers: { ...running.answers }, values: final.values ?? {}, ...(final.error === undefined ? {} : { error: final.error }) } satisfies StepReply;
}

export async function begin(environment: Environment, tool: ToolDefinition, request: JsonObject, work: ToolWork, handle: (args: JsonObject) => JsonObject): Promise<JsonObject> {
  const args = ownArguments(request);
  const step = stepNumber(request[controls.step]);
  const runId = text(request[controls.run_id], controls.run_id);
  const startToken = text(request[controls.start_token], controls.start_token);
  if (request[controls.subject] === undefined) return inline(environment, tool, args, step, work);
  const subject = parseSubject(request[controls.subject], controls.subject);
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
    const entry: Entry = { tool: tool.key, status: statuses.running, answers: [], values: {}, handle: handle(args), status_tool: tool.status_tool!, wait_seconds: outcomesConfig.wait_seconds };
    await writeOutcome(environment.downloads, subject, { ...outcome, steps: { ...outcome.steps, [String(step)]: entry } });
    void launch(context(environment, subject, outcome.run_id, step, tool.key, args, entry.handle), work.work, work.settle);
    return replyOf(environment, subject, outcome.run_id, step, entry);
  });
}

async function held(done: Promise<void>, milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
  const ended = new AbortController();
  const stop = signal === undefined ? ended.signal : AbortSignal.any([signal, ended.signal]);
  try { await Promise.race([done, delay(milliseconds, undefined, { signal: stop }).catch(() => undefined)]); }
  finally { ended.abort(); }
}

async function standing(environment: Environment, subject: Subject, runId: string | undefined, step: number, reported: ReadonlySet<string>, works: ReadonlyMap<string, ToolWork>, argumentsOf: (entry: Entry) => JsonObject): Promise<JsonObject> {
  const found = await environment.locks.hold(subject, async (): Promise<{ readonly reply: JsonObject } | { readonly entry: Entry; readonly run_id: string }> => {
    const outcome = await readOutcome(environment.downloads, subject);
    if (outcome === undefined || outcome.run_id !== runId) return { reply: refusal(runId, step, stepError(errors.run_unknown)) };
    const entry = outcome.steps[String(step)];
    if (entry === undefined || !reported.has(entry.tool)) return { reply: refusal(outcome.run_id, step, stepError(errors.step_not_started)) };
    if (entry.status !== statuses.running || environment.registry.holds(workKey(subject, step))) return { reply: await replyOf(environment, subject, outcome.run_id, step, entry) };
    return { entry, run_id: outcome.run_id };
  });
  if ("reply" in found) return found.reply;
  const { entry } = found;
  const work = works.get(entry.tool);
  if (work === undefined) return replyOf(environment, subject, found.run_id, step, entry);
  const interrupted = context(environment, subject, found.run_id, step, entry.tool, argumentsOf(entry), entry.handle);
  if (work.reads) {
    void launch(interrupted, work.work);
    return replyOf(environment, subject, found.run_id, step, entry);
  }
  await environment.registry.add(workKey(subject, step), async () => {
    const final = await check(interrupted, work.settle, endsOf(errors.checked.interrupted, false));
    if ("resume" in final) void launch(interrupted, final.resume, work.settle);
    else await settleEntry(interrupted, final);
  });
  return environment.locks.hold(subject, async () => {
    const outcome = await readOutcome(environment.downloads, subject);
    const current = outcome?.steps[String(step)];
    return current === undefined ? refusal(found.run_id, step, stepError(errors.step_not_started)) : replyOf(environment, subject, found.run_id, step, current);
  });
}

export async function status(environment: Environment, request: JsonObject, reported: ReadonlySet<string>, works: ReadonlyMap<string, ToolWork>, argumentsOf: (entry: Entry) => JsonObject, signal?: AbortSignal): Promise<JsonObject> {
  const step = stepNumber(request[controls.step]);
  const runId = text(request[controls.run_id], controls.run_id);
  const subject = parseSubject(request[controls.subject], controls.subject);
  const hold = holdSeconds(request[controls.hold_seconds]);
  const ends = hold === undefined ? undefined : Date.now() + hold * outcomesConfig.second_ms;
  let reply = await standing(environment, subject, runId, step, reported, works, argumentsOf);
  while (ends !== undefined && reply.status === statuses.running && signal?.aborted !== true) {
    const left = ends - Date.now();
    const done = environment.registry.done(workKey(subject, step));
    if (left <= 0 || done === undefined) break;
    await held(done, left, signal);
    reply = await standing(environment, subject, runId, step, reported, works, argumentsOf);
  }
  return reply;
}

export function requireSubject(step: StepContext): Subject {
  if (step.subject === undefined) refuse(errors.subject_required);
  return step.subject;
}

export function isRecord(value: unknown): value is JsonObject {
  return isObject(value);
}
