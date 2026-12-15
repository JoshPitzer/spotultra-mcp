import { ApiOperationsError, type JsonObject, type ReplacingWriter, type WorkRegistry } from "@spotultra/server-core";
import type { PayloadReader } from "../layout/payloads.js";
import { subjectKey, type Subject } from "../layout/paths.js";
import type { RefreshPolicy } from "../operations/refresh-policy.js";
import type { JobPolicy } from "../operations/job-policy.js";
import { ReplyUnread, type CallEnvironment } from "../operations/call.js";
import { type Final } from "./wire.js";
import { outcomesConfig } from "../outcomes/config.js";
import { readOutcome, writeOutcome, type Entry, type Outcome } from "../outcomes/store.js";
import type { SubjectLocks } from "../outcomes/subject-locks.js";
import { errors, refuse, stepError, type StepError } from "../shared/errors.js";

const statuses = outcomesConfig.statuses;

export interface Environment extends CallEnvironment {
  readonly refreshPolicy: RefreshPolicy;
  readonly jobPolicy: JobPolicy;
  readonly downloads: ReplacingWriter;
  readonly catalog: string;
  readonly payloads: PayloadReader;
  readonly locks: SubjectLocks;
  readonly registry: WorkRegistry;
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

type Work = (context: StepContext) => Promise<Final>;
export interface Resume {
  readonly resume: Work;
}

export interface Ends {
  readonly not_made: StepError;
  readonly unknown: StepError;
  unseen(values: JsonObject, wait?: Resume): Final | Resume;
}

type Settle = (context: StepContext, ends: Ends) => Promise<Final | Resume>;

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

export function finalOf(error: unknown): Final {
  return error instanceof StepFailure ? error.final : failed(errorOf(error));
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

export function context(environment: Environment, subject: Subject | undefined, runId: string, step: number, tool: string, args: JsonObject, handle: JsonObject): StepContext {
  let current = handle;
  const files: string[] = [];
  const made: StepContext = {
    environment, subject, run_id: runId, step, tool, args, files,
    handle: () => current,
    async record(update) {
      current = { ...current, ...update };
      const recorded = current;
      await amend(made, (entry) => ({ ...entry, handle: recorded }));
    },
  };
  return made;
}

export async function settleEntry(step: StepContext, final: Final): Promise<void> {
  await amend(step, (entry) => ({
    tool: step.tool, status: final.status, files: [...step.files], values: final.values ?? {}, handle: step.handle(),
    ...(final.error === undefined ? {} : { error: final.error }),
    ...(entry.unread_reply === undefined ? {} : { unread_reply: entry.unread_reply }),
  }));
}

export function endsOf(reason: string, accepted: boolean): Ends {
  const notMade = stepError(errors.change_not_made, reason);
  const unknown = stepError(errors.work_interrupted, reason);
  return { not_made: notMade, unknown, unseen: (values, wait) => accepted ? wait ?? uncertain(unknown, values) : failed(notMade, values) };
}

export async function check(step: StepContext, settle: Settle | undefined, ends: Ends): Promise<Final | Resume> {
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

export function workKey(subject: Subject, step: number): string {
  return JSON.stringify([subjectKey(subject), step]);
}

export function launch(step: StepContext, work: Work, settle?: Settle): Promise<void> {
  return step.environment.registry.add(workKey(step.subject!, step.step), async () => {
    await settleEntry(step, await finalFrom(step, work, settle));
  });
}

export function heldRunning(environment: Environment, subject: Subject, outcome: Outcome): boolean {
  return Object.entries(outcome.steps).some(([number, entry]) => entry.status === statuses.running && environment.registry.holds(workKey(subject, Number(number))));
}

export function requireSubject(step: StepContext): Subject {
  if (step.subject === undefined) refuse(errors.subject_required);
  return step.subject;
}
