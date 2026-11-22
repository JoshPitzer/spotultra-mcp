import type { JsonObject } from "@spotultra/server-core";
import { connectionListPlace, places, workspacePlace } from "../layout/paths.js";
import { body, list, read, withCall } from "../operations/call.js";
import { operationFor, operations, slotValues, type Columns } from "../operations/table.js";
import { fileAnswer } from "../work/answers.js";
import { completed, failed, type Final, type StepContext } from "../work/steps.js";
import { failureOf } from "../operations/call.js";
import { fileFailure, fileItem, guidArgument, readFor, target } from "./common.js";
import { operationsConfig } from "../operations/config.js";
import { toolsConfig } from "./config.js";
import { scheduleRolesOf } from "./schedule.js";

export async function readWorkspace(step: StepContext): Promise<Final> {
  const workspace = guidArgument(step, operationsConfig.arguments.workspace);
  return withCall(step.environment, undefined, async (call) => {
    const operation = operationFor(operations.read_workspace, false);
    const answer = await read(call, operation, slotValues(operation, { workspace }));
    const place = workspacePlace(workspace);
    const inStep = place.slice(-1);
    if (!answer.ok) {
      const error = failureOf(answer);
      await fileAnswer(step, inStep, place, { error: error.message });
      return failed(error);
    }
    await fileAnswer(step, inStep, place, { answer: await body(answer) });
    return completed();
  });
}

export async function readConnections(step: StepContext): Promise<Final> {
  return withCall(step.environment, undefined, async (call) => {
    const operation = operationFor(operations.list_connections, false);
    const answer = await read(call, operation, {});
    const place = connectionListPlace();
    const inStep = place.slice(-1);
    if (!answer.ok) {
      const error = failureOf(answer);
      await fileAnswer(step, inStep, place, { error: error.message });
      return failed(error);
    }
    await fileAnswer(step, inStep, place, { answer: await list(answer) });
    return completed();
  });
}

function itemRead(columns: (step: StepContext) => Columns, place: readonly string[], listed: boolean, extra: () => Readonly<Record<string, unknown>> = () => ({})): (step: StepContext) => Promise<Final> {
  return async (step) => {
    const on = target(step);
    const chosen = columns(step);
    return withCall(step.environment, undefined, async (call) => {
      const answer = await readFor(call, chosen, on, extra() as JsonObject);
      if (!answer.ok) return fileFailure(step, on, place, answer);
      await fileItem(step, on, place, { answer: listed ? await list(answer) : await body(answer) });
      return completed();
    });
  };
}

export async function readDataSources(step: StepContext): Promise<Final> {
  const on = target(step);
  return withCall(step.environment, undefined, async (call) => {
    const sources = await readFor(call, operations.data_sources, on);
    await fileItem(step, on, places.data_sources, sources.ok ? { answer: await list(sources) } : { error: failureOf(sources).message });
    const operation = operationFor(operations.item_connections, false);
    const connections = await read(call, operation, slotValues(operation, on));
    if (!connections.ok) return fileFailure(step, on, places.item_connections, connections);
    await fileItem(step, on, places.item_connections, { answer: await list(connections) });
    return completed();
  });
}
export const readRefreshHistory = itemRead(() => operations.refresh_history, places.history, true, () => ({ top: toolsConfig.refresh.history_top }));
export const readRefreshSchedule = itemRead((step) => scheduleRolesOf(step.args).read, places.schedule, false);
export const readModel = itemRead(() => operations.read_model, places.model, false);
export const readReport = itemRead(() => operations.read_report, places.report, false);
