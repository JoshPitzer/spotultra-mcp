import { type JsonObject } from "@spotultra/server-core";
import { type Subject } from "../layout/paths.js";
import { readOutcome, type Entry } from "../outcomes/store.js";
import { errors, stepError } from "../shared/errors.js";
import { check, context, endsOf, launch, settleEntry, workKey, type Environment, type ToolWork } from "./step-lifecycle.js";
import { refusal, replyOf } from "./wire.js";

export async function recoverEntry(environment: Environment, subject: Subject, runId: string, step: number, entry: Entry, works: ReadonlyMap<string, ToolWork>, argumentsOf: (entry: Entry) => JsonObject): Promise<JsonObject> {
  const work = works.get(entry.tool);
  if (work === undefined) return replyOf(runId, step, entry);
  const interrupted = context(environment, subject, runId, step, entry.tool, argumentsOf(entry), entry.handle);
  if (work.reads) {
    void launch(interrupted, work.work);
    return replyOf(runId, step, entry);
  }
  await environment.registry.add(workKey(subject, step), async () => {
    const final = await check(interrupted, work.settle, endsOf(errors.checked.interrupted, false));
    if ("resume" in final) void launch(interrupted, final.resume, work.settle);
    else await settleEntry(interrupted, final);
  });
  return environment.locks.hold(subject, async () => {
    const outcome = await readOutcome(environment.downloads, subject);
    const current = outcome?.steps[String(step)];
    return current === undefined ? refusal(runId, step, stepError(errors.step_not_started)) : replyOf(runId, step, current);
  });
}
