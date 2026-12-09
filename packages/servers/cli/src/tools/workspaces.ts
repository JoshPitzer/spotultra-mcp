import { isObject, sameNameKey, type JsonObject } from "@spotultra/server-core";
import { capacityListPlace, workspaceListPlace, workspacePlace } from "../layout/paths.js";
import { body, failureOf, list, read, ReplyUnread, withCall, write, type Call, type Reply } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, operations, slotValues, type Columns } from "../operations/table.js";
import { errors, stepError } from "../shared/errors.js";
import { fileAnswer, textOf } from "../work/answers.js";
import { completed, failed, uncertain, type Final, type StepContext } from "../work/steps.js";
import { guidArgument } from "./common.js";
import { toolsConfig } from "./config.js";

const { name_member: nameMember, capacity_members: capacityMembers, reply: keys } = toolsConfig.workspaces;
const idMember = operationsConfig.item_id_member;
const names = operationsConfig.arguments;

type Listed = { readonly records: readonly unknown[] } | { readonly refused: Reply };

function named(records: readonly unknown[], displayName: string): Record<string, unknown>[] {
  const key = sameNameKey(displayName);
  return records.filter((record): record is Record<string, unknown> => isObject(record) && typeof record[nameMember] === "string" && sameNameKey(record[nameMember]) === key && typeof record[idMember] === "string");
}

function nameOf(record: Record<string, unknown>): string {
  return record[nameMember] as string;
}

export function matchesOf(records: readonly unknown[], displayName: string): JsonObject[] {
  return named(records, displayName).map((record) => ({ [keys.id]: record[idMember] as string, [keys.name]: nameOf(record) }));
}

async function listed(step: StepContext, call: Call, fileRefusal: boolean, columns: Columns = operations.list_workspaces, place: readonly string[] = workspaceListPlace()): Promise<Listed> {
  const answer = await read(call, operationFor(columns, false), {});
  const inStep = place.slice(-1);
  if (!answer.ok) {
    if (fileRefusal) await fileAnswer(step, inStep, place, { error: failureOf(answer).message });
    return { refused: answer };
  }
  const records = await list(call, answer);
  await fileAnswer(step, inStep, place, { answer: records });
  return { records };
}

function workspaceValues(id: string, displayName: string, created: boolean): JsonObject {
  return { [keys.id]: id, [keys.name]: displayName, [keys.created]: created };
}

export async function findWorkspaces(step: StepContext): Promise<Final> {
  const displayName = textOf(step.args[names.display_name], names.display_name);
  return withCall(step.environment, undefined, async (call) => {
    const found = await listed(step, call, true);
    if ("refused" in found) return failed(failureOf(found.refused));
    return completed({ [keys.matches]: matchesOf(found.records, displayName) });
  });
}

async function sent(call: Call, values: Readonly<Record<string, unknown>>): Promise<Reply | undefined> {
  const operation = operationFor(operations.create_workspace, false);
  try {
    return await write(call, operation, slotValues(operation, values));
  } catch (error) {
    if (error instanceof ReplyUnread) return undefined;
    throw error;
  }
}

export async function createWorkspace(step: StepContext): Promise<Final> {
  const displayName = textOf(step.args[names.display_name], names.display_name);
  const capacity = step.args[names.capacity] === undefined ? undefined : guidArgument(step, names.capacity);
  return withCall(step.environment, undefined, async (call) => {
    const before = await listed(step, call, true);
    if ("refused" in before) return failed(failureOf(before.refused));
    const existing = named(before.records, displayName);
    if (existing.length > 1) return failed(stepError(errors.workspace_name_ambiguous), { [keys.matches]: matchesOf(before.records, displayName) });
    const [found] = existing;
    if (found !== undefined) {
      const id = found[idMember] as string;
      await fileAnswer(step, workspacePlace(id).slice(-1), workspacePlace(id), { answer: found });
      return completed(workspaceValues(id, nameOf(found), false));
    }
    const answer = await sent(call, { display_name: displayName, capacity });
    if (answer !== undefined && answer.ok && !answer.uncertain) {
      const created = await body(call, answer);
      const id = isObject(created) ? created[idMember] : undefined;
      if (isObject(created) && typeof id === "string") {
        await fileAnswer(step, workspacePlace(id).slice(-1), workspacePlace(id), { answer: created });
        return completed(workspaceValues(id, typeof created[nameMember] === "string" ? created[nameMember] : displayName, true));
      }
    }
    const lost = answer === undefined || answer.uncertain || answer.ok;
    const after = await listed(step, call, false);
    const again = "refused" in after ? [] : named(after.records, displayName);
    const [match] = again;
    if (match !== undefined && again.length === 1) return completed(workspaceValues(match[idMember] as string, nameOf(match), lost));
    if (lost || answer === undefined) return uncertain(stepError(errors.uncertain));
    return failed(failureOf(answer));
  });
}

function capacityOf(record: Record<string, unknown>): JsonObject {
  return { [keys.id]: record[idMember] as string, [keys.name]: record[nameMember] as string, ...Object.fromEntries(capacityMembers.map((member) => [member, record[member] as string])) };
}

export async function listCapacities(step: StepContext): Promise<Final> {
  return withCall(step.environment, undefined, async (call) => {
    const found = await listed(step, call, true, operations.list_capacities, capacityListPlace());
    if ("refused" in found) return failed(failureOf(found.refused));
    return completed({ [keys.capacities]: found.records.filter((record): record is Record<string, unknown> => isObject(record)).map(capacityOf) });
  });
}
