import { isObject, type JsonObject } from "@spotultra/server-core";
import { places } from "../layout/paths.js";
import { notFoundReply, read, withCall, write } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, operations, slotValues } from "../operations/table.js";
import { errors, refuse } from "../shared/errors.js";
import { completed, failed, uncertain, type Ends, type Final, type StepContext } from "../work/steps.js";
import { target, type Target } from "./common.js";
import { fileItem } from "./file-answers.js";
import { toolsConfig } from "./config.js";
import { endOf } from "./ends.js";
import { plainPath } from "./payloads.js";

const names = operationsConfig.arguments;
const settings = toolsConfig.shortcuts;

interface Shortcut {
  readonly on: Target;
  readonly path: string;
  readonly name: string;
  readonly target: JsonObject;
}

function shortcutOf(step: StepContext): Shortcut {
  const given = step.args[names.target];
  if (!isObject(given) || !Object.keys(given).length) refuse(errors.input_invalid, names.target);
  return { on: target(step), path: plainPath(step.args, names.path), name: plainPath(step.args, names.name), target: given };
}

function leaves(value: JsonObject, prefix: string): Record<string, unknown> {
  const found: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    const slot = prefix + settings.target_separator + key;
    if (isObject(inner)) Object.assign(found, leaves(inner, slot));
    else found[slot] = inner;
  }
  return found;
}

export async function createShortcut(step: StepContext): Promise<Final> {
  const shortcut = shortcutOf(step);
  return withCall(step.environment, undefined, async (call) => {
    const operation = operationFor(operations.create_shortcut, false);
    const values = { ...slotValues(operation, { ...shortcut.on, conflict: settings.conflict_policy, path: shortcut.path, name: shortcut.name }), ...leaves(shortcut.target, operation.slots.target!) };
    const answer = await write(call, operation, values);
    if (!answer.ok) return endOf(answer);
    await fileItem(step, shortcut.on, places.shortcut, { answer: { path: shortcut.path, name: shortcut.name, target: shortcut.target } });
    return completed({ path: shortcut.path, name: shortcut.name });
  });
}

export async function settleShortcut(step: StepContext, ends: Ends): Promise<Final> {
  const shortcut = shortcutOf(step);
  return withCall(step.environment, undefined, async (call) => {
    const operation = operationFor(operations.read_shortcut, false);
    const answer = await read(call, operation, slotValues(operation, { ...shortcut.on, path: shortcut.path, name: shortcut.name }));
    if (answer.ok) return completed({ path: shortcut.path, name: shortcut.name });
    return notFoundReply(answer) ? failed(ends.not_made) : uncertain(ends.unknown);
  });
}
