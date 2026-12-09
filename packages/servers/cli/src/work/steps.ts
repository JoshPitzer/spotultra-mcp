import { setTimeout as delay } from "node:timers/promises";
import { randomHex, type JsonObject } from "@spotultra/server-core";
import { runFolder, type Subject } from "../layout/paths.js";
import "../operations/call.js";
import { workConfig } from "./config.js";
import { beginRequest, inlineReply, refusal, replyOf, statusRequest, type Final } from "./wire.js";
import { outcomesConfig } from "../outcomes/config.js";
import { readOutcome, writeOutcome, type Entry, type Outcome } from "../outcomes/store.js";
import { errors, stepError } from "../shared/errors.js";
import { context, finalOf, heldRunning, launch, workKey, type Environment, type ToolDefinition, type ToolWork } from "./step-lifecycle.js";
import { recoverEntry } from "./step-recovery.js";

export { ownArguments, replyOf, type Final } from "./wire.js";
export { StepFailure, failed, completed, uncertain, requireSubject, isRecord, type Environment, type StepContext, type Work, type Resume, type Ends, type Settle, type ToolWork, type ToolDefinition } from "./step-lifecycle.js";

const statuses = outcomesConfig.statuses;

async function inline(environment: Environment, tool: ToolDefinition, args: JsonObject, step: number, work: ToolWork): Promise<JsonObject> {
  const runId = randomHex(workConfig.run_id_bytes);
  const running = context(environment, undefined, runId, step, tool.key, args, {});
  let final: Final;
  try { final = await work.work(running); } catch (error) { final = finalOf(error); }
  return inlineReply(runId, step, running.files, final);
}

export async function begin(environment: Environment, tool: ToolDefinition, request: JsonObject, work: ToolWork, handle: (args: JsonObject) => JsonObject): Promise<JsonObject> {
  const { args, step, runId, startToken, subject } = beginRequest(request);
  if (subject === undefined) return inline(environment, tool, args, step, work);
  return environment.locks.hold(subject, async () => {
    const current = await readOutcome(environment.downloads, subject);
    let outcome: Outcome;
    if (runId !== undefined) {
      if (current === undefined || current.run_id !== runId) return refusal(runId, step, stepError(errors.run_unknown));
      outcome = current;
    } else if (startToken !== undefined && current !== undefined && current.start_token === startToken) outcome = current;
    else if (current !== undefined && heldRunning(environment, subject, current)) return refusal(current.run_id, step, stepError(errors.run_in_progress));
    else {
      outcome = { run_id: randomHex(workConfig.run_id_bytes), ...(startToken === undefined ? {} : { start_token: startToken }), steps: {} };
      await environment.downloads.remove(runFolder(subject));
      await writeOutcome(environment.downloads, subject, outcome);
    }
    if (outcome.steps[String(step)] !== undefined) return refusal(outcome.run_id, step, stepError(errors.step_already_done));
    const entry: Entry = { tool: tool.key, status: statuses.running, files: [], values: {}, handle: handle(args), status_tool: tool.status_tool!, wait_seconds: workConfig.wait_seconds };
    await writeOutcome(environment.downloads, subject, { ...outcome, steps: { ...outcome.steps, [String(step)]: entry } });
    void launch(context(environment, subject, outcome.run_id, step, tool.key, args, entry.handle), work.work, work.settle);
    return replyOf(outcome.run_id, step, entry);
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
    if (entry.status !== statuses.running || environment.registry.holds(workKey(subject, step))) return { reply: replyOf(outcome.run_id, step, entry) };
    return { entry, run_id: outcome.run_id };
  });
  if ("reply" in found) return found.reply;
  return recoverEntry(environment, subject, found.run_id, step, found.entry, works, argumentsOf);
}

export async function status(environment: Environment, request: JsonObject, reported: ReadonlySet<string>, works: ReadonlyMap<string, ToolWork>, argumentsOf: (entry: Entry) => JsonObject, signal?: AbortSignal): Promise<JsonObject> {
  const { step, runId, subject, hold } = statusRequest(request);
  const ends = hold === undefined ? undefined : Date.now() + hold * workConfig.second_ms;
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
