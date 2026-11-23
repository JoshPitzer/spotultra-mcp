import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { isGuid, places } from "../layout/paths.js";
import { list, read, withCall, write } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, operations, slotValues } from "../operations/table.js";
import { errors, refuse } from "../shared/errors.js";
import { readRequest } from "../work/answers.js";
import { completed, failed, uncertain, type Ends, type Final, type Resume, type StepContext } from "../work/steps.js";
import { fileItem, target, type Target } from "./common.js";
import { endOf } from "./ends.js";

interface Binding {
  readonly connection_id: string;
  readonly connectivity_type: string;
  readonly type: string;
  readonly path: string;
}

interface BindAnswer {
  readonly bindings: readonly JsonObject[];
}

interface BindHandle {
  readonly sent?: JsonValue;
}

interface BindValues {
  readonly bound: readonly JsonObject[];
}

async function requested(step: StepContext): Promise<readonly Binding[]> {
  const request = await readRequest(step);
  const bindings = request[operationsConfig.request_keys.bindings];
  if (!Array.isArray(bindings) || !bindings.every((entry) => isObject(entry) && isGuid(entry.connection_id) && typeof entry.connectivity_type === "string" && typeof entry.type === "string" && typeof entry.path === "string")) refuse(errors.request_invalid, operationsConfig.request_keys.bindings);
  return bindings as unknown as Binding[];
}

function shown(bindings: readonly Binding[]): JsonObject[] {
  return bindings.map((entry) => ({ connection_id: entry.connection_id, connectivity_type: entry.connectivity_type, type: entry.type, path: entry.path } satisfies Binding));
}

async function fileBindings(step: StepContext, on: Target, made: readonly Binding[]): Promise<void> {
  await fileItem(step, on, places.bindings, { answer: { bindings: shown(made) } satisfies BindAnswer });
}

export async function bindConnections(step: StepContext): Promise<Final> {
  const on = target(step);
  const bindings = await requested(step);
  return withCall(step.environment, undefined, async (call) => {
    const operation = operationFor(operations.bind_connection, false);
    const made: Binding[] = [];
    for (const binding of bindings) {
      await step.record({ sent: made.length + 1 } satisfies BindHandle);
      const answer = await write(call, operation, slotValues(operation, { ...on, ...binding }));
      if (!answer.ok) {
        await fileBindings(step, on, made);
        return { ...endOf(answer), values: { bound: shown(made) } satisfies BindValues };
      }
      made.push(binding);
    }
    await fileBindings(step, on, made);
    return completed({ bound: shown(made) } satisfies BindValues);
  });
}

export async function settleBind(step: StepContext, ends: Ends): Promise<Final | Resume> {
  const on = target(step);
  const bindings = await requested(step);
  const handle: BindHandle = step.handle();
  const sent = handle.sent;
  const unsent = typeof sent === "number" ? sent : 0;
  return withCall(step.environment, undefined, async (call): Promise<Final | Resume> => {
    const operation = operationFor(operations.item_connections, false);
    const answer = await read(call, operation, slotValues(operation, on));
    if (!answer.ok) return uncertain(ends.unknown);
    const there = new Set((await list(answer)).map((entry) => isObject(entry) ? String(entry[operationsConfig.connection_id_member]).toLowerCase() : ""));
    const bound = bindings.filter((binding) => there.has(binding.connection_id.toLowerCase()));
    const values = { bound: shown(bound) } satisfies BindValues;
    if (bindings.some((binding, index) => index >= unsent && !bound.includes(binding))) return failed(ends.not_made, values);
    if (bound.length !== bindings.length) return ends.unseen(values);
    await fileBindings(step, on, bound);
    return completed({ bound: shown(bound) } satisfies BindValues);
  });
}
