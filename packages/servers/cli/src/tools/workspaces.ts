import { isObject, sameNameKey, type JsonObject } from "@spotultra/server-core";
import { capacityListPlace, workspaceListPlace, workspacePlace } from "../layout/paths.js";
import { body, failureOf, list, read, ReplyUnread, withCall, write, type Call, type Reply } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, slotValues, type Columns } from "../operations/table.js";
import { errors, stepError } from "../shared/errors.js";
import { fileAnswer, textOf } from "../work/answers.js";
import { completed, failed, uncertain, type Final, type StepContext } from "../work/steps.js";
import { guidArgument } from "./common.js";
import { exchange } from "../shared/config.js";
import type { ResponsePolicy } from "../operations/response-policy.js";

const { id, name } = exchange.workspace;
const { matches, created, capacities } = exchange.values;
const keys = { id, name, matches, created, capacities };
type WorkspaceFields = ResponsePolicy["workspace"];
const names = operationsConfig.arguments;

type Listed = { readonly records: readonly unknown[] } | { readonly refused: Reply };

function named(records: readonly unknown[], displayName: string, fields: WorkspaceFields): Record<string, unknown>[] {
  const key = sameNameKey(displayName);
  return records.filter((record): record is Record<string, unknown> => {
    if (!isObject(record)) return false;
    const label = record[fields.name];
    return typeof label === "string" && sameNameKey(label) === key && typeof record[fields.id] === "string";
  });
}

function matchesOf(records: readonly Record<string, unknown>[], fields: WorkspaceFields): JsonObject[] {
  return records.map(record => ({ [keys.id]: record[fields.id] as string, [keys.name]: record[fields.name] as string }));
}

async function listed(step: StepContext, call: Call, fileRefusal: boolean, columns: Columns = call.operations.list_workspaces, place: readonly string[] = workspaceListPlace()): Promise<Listed> {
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
    const fields = call.policies.responses.workspace;
    return completed({ [keys.matches]: matchesOf(named(found.records, displayName, fields), fields) });
  });
}

async function sent(call: Call, values: Readonly<Record<string, unknown>>): Promise<Reply | undefined> {
  const operation = operationFor(call.operations.create_workspace, false);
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
    const fields = call.policies.responses.workspace;
    const before = await listed(step, call, true);
    if ("refused" in before) return failed(failureOf(before.refused));
    const existing = named(before.records, displayName, fields);
    if (existing.length > 1) return failed(stepError(errors.workspace_name_ambiguous), { [keys.matches]: matchesOf(existing, fields) });
    const [found] = existing;
    if (found !== undefined) {
      const id = found[fields.id] as string;
      await fileAnswer(step, workspacePlace(id).slice(-1), workspacePlace(id), { answer: found });
      return completed(workspaceValues(id, found[fields.name] as string, false));
    }
    const answer = await sent(call, { display_name: displayName, capacity });
    if (answer !== undefined && answer.ok && !answer.uncertain) {
      const created = await body(call, answer);
      const id = isObject(created) ? created[fields.id] : undefined;
      if (isObject(created) && typeof id === "string") {
        await fileAnswer(step, workspacePlace(id).slice(-1), workspacePlace(id), { answer: created });
        const createdName = created[fields.name];
        return completed(workspaceValues(id, typeof createdName === "string" ? createdName : displayName, true));
      }
    }
    const lost = answer === undefined || answer.uncertain || answer.ok;
    const after = await listed(step, call, false);
    const again = "refused" in after ? [] : named(after.records, displayName, fields);
    const [match] = again;
    if (match !== undefined && again.length === 1) return completed(workspaceValues(match[fields.id] as string, match[fields.name] as string, lost));
    if (lost || answer === undefined) return uncertain(stepError(errors.uncertain));
    return failed(failureOf(answer));
  });
}

function capacityOf(record: Record<string, unknown>, fields: ResponsePolicy["capacity"]): JsonObject {
  const attributes = fields.attributes.map(({ key, source }) => [key, record[source] as string]);
  return { [keys.id]: record[fields.id] as string, [keys.name]: record[fields.name] as string, ...Object.fromEntries(attributes) };
}

export async function listCapacities(step: StepContext): Promise<Final> {
  return withCall(step.environment, undefined, async (call) => {
    const found = await listed(step, call, true, call.operations.list_capacities, capacityListPlace());
    if ("refused" in found) return failed(failureOf(found.refused));
    return completed({ [keys.capacities]: found.records.filter((record): record is Record<string, unknown> => isObject(record)).map(record => capacityOf(record, call.policies.responses.capacity)) });
  });
}
