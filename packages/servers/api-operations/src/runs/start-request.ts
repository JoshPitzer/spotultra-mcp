import { runRequestMembers } from "../protocol/runs.js";
import { buildPlan, parsePlanRequest, planRequestMembers, planView, replyMembers, roles } from "../planning/execution-contract.js";
import { plannedConditions } from "./condition-sentences.js";
import { ApiOperationsError, executionConfig, interleave, resolveSelect, type InvocationContext, type JsonObject } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import { refuse } from "./run-errors.js";
import type { RunnerDependencies } from "./runner-types.js";
import type { RunState } from "./types.js";
import type { createRunFactory } from "./run-creation.js";
import type { createRunPersistence } from "./persistence.js";

const { errors, texts } = runsConfig;
const argumentNames = executionConfig.arguments;
const requestNames = planRequestMembers;
const toolArguments = runRequestMembers;
const projectionKeys: readonly string[] = [argumentNames.select, argumentNames.max_items, argumentNames.max_bytes];

type StartWork = ReturnType<typeof createRunFactory> & Pick<ReturnType<typeof createRunPersistence>, "startedRun"> & {
  settle(run: RunState, signal: AbortSignal): Promise<JsonObject>;
  carry(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject>;
};

export function createStartRequestHandler(deps: RunnerDependencies, { plan, fresh, startedRun, settle, carry }: StartWork) {
  return async function startRequest(request: JsonObject, owner: string, context: InvocationContext, signal: AbortSignal, pin: (id: string) => void): Promise<JsonObject> {
    if (request[requestNames.goal] === undefined) refuse(errors.request_invalid);
    const startToken = request[toolArguments.start_token];
    if (startToken !== undefined && (typeof startToken !== "string" || startToken.length === 0)) refuse(errors.request_invalid);
    const repeated = startToken === undefined ? undefined : await startedRun(owner, startToken, context, pin);
    if (repeated !== undefined) return settle(repeated, signal);
    const computed = await plan(request);
    if (!computed.plan.runnable) {
      const asked = await buildPlan(deps.corpus, parsePlanRequest({ [requestNames.goal]: request[requestNames.goal], ...(request[requestNames.answers] === undefined ? {} : { [requestNames.answers]: request[requestNames.answers] }) }));
      throw new ApiOperationsError(errors.not_runnable.code, errors.not_runnable.message, { [replyMembers.reply]: { ...planView(asked), ...plannedConditions(asked) } });
    }
    const projection: Record<string, unknown> = {};
    for (const key of projectionKeys) if (request[key] !== undefined) projection[key] = request[key];
    const selecting = projection[argumentNames.select];
    if (Array.isArray(selecting)) {
      const stated = selecting.filter((path): path is string => typeof path === "string");
      const returned = new Set<string>();
      let known = true;
      for (const step of computed.plan.steps) {
        if (step.role !== roles.goal) continue;
        const selectable = (await deps.corpus.form(step.operation)).selectable;
        if (selectable === undefined) known = false;
        else for (const path of selectable) returned.add(path);
      }
      const unknown = known ? resolveSelect([...returned], stated).unknown : [];
      if (unknown.length) {
        const listed = [...returned].slice(0, errors.select_unknown.max_listed);
        const more = returned.size > listed.length ? interleave(errors.select_unknown.more, [String(returned.size - listed.length)]) : "";
        throw new ApiOperationsError(errors.select_unknown.code, interleave(errors.select_unknown.parts, [unknown.map((name) => JSON.stringify(name)).join(texts.list_separator), listed.join(texts.list_separator) + more]));
      }
    }
    const earlier = startToken === undefined ? undefined : await startedRun(owner, startToken, context, pin);
    if (earlier !== undefined) return settle(earlier, signal);
    const concurrent = startToken === undefined ? undefined : deps.store.started(owner, startToken);
    const admitted = concurrent === undefined ? undefined : deps.store.run(concurrent, owner);
    if (admitted) return settle(admitted, signal);
    const run = deps.store.create(owner, (id) => fresh(id, owner, startToken, computed, projection));
    pin(run.id);
    await deps.disk?.hold(run.id);
    return carry(run, context, signal);
  };
}
