import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { isGuid, payloadFolder, places, plainSegments } from "../layout/paths.js";
import { body, read, waitOperation, withCall, write, type Call, type Reply } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { type ConfiguredOperation, deployRoles, operationFor, operations, slotValues } from "../operations/table.js";
import { errors, refuse, stepError } from "../shared/errors.js";
import { textOf } from "../work/answers.js";
import { completed, failed, requireSubject, uncertain, type Ends, type Final, type Resume, type StepContext } from "../work/steps.js";
import { fileItem, guidArgument, readFor } from "./common.js";
import { endOf } from "./ends.js";
import { lroPolicy } from "../operations/call.js";

const names = operationsConfig.arguments;
const part = operationsConfig.part;

interface Deploy {
  readonly workspace: string;
  readonly type: string;
  readonly item: string | undefined;
  readonly operation: ConfiguredOperation;
}

interface DeployValues {
  readonly item_id: string;
  readonly created: boolean;
  readonly url?: string;
}

interface DeployAnswer {
  readonly item_id: string;
  readonly type: string;
  readonly created: boolean;
  readonly url?: string;
}

interface DeployHandle {
  readonly operation_id?: JsonValue;
}

function deployOf(step: StepContext): Deploy {
  const workspace = guidArgument(step, names.workspace);
  const type = step.args[names.type];
  const roles = typeof type === "string" ? deployRoles(type) : undefined;
  if (roles === undefined) refuse(errors.input_invalid, names.type);
  const item = step.args[names.item] === undefined ? undefined : guidArgument(step, names.item);
  return { workspace, type: type as string, item, operation: operationFor(item === undefined ? roles.create : roles.update, false) };
}

async function payloadFiles(folder: string): Promise<readonly string[]> {
  let entries;
  try { entries = await readdir(folder, { recursive: true, withFileTypes: true }); }
  catch { return []; }
  return entries.filter((entry) => entry.isFile()).map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join(layoutConfig.path_separator)).sort();
}

function payloadName(args: Readonly<Record<string, unknown>>): readonly string[] {
  const name = args[names.payload];
  const segments = typeof name === "string" ? plainSegments(name) : undefined;
  if (segments === undefined) refuse(errors.input_invalid, names.payload);
  return segments;
}

export function checkDeploy(args: Readonly<Record<string, unknown>>): void {
  if (args[names.item] === undefined) textOf(args[names.display_name], names.display_name);
  payloadName(args);
}

async function deployed(step: StepContext, call: Call, deploy: Deploy, result: unknown): Promise<Final> {
  const itemId = deploy.item ?? (isObject(result) ? result[operationsConfig.item_id_member] : undefined);
  if (!isGuid(itemId)) return failed(stepError(errors.operation_failed));
  const on = { workspace: deploy.workspace, item: itemId };
  let url: unknown;
  if (deploy.type === operationsConfig.report_type) {
    const report = await readFor(call, operations.read_report, on);
    const value = report.ok ? await body(report) : undefined;
    url = isObject(value) ? value[operationsConfig.report_url_member] : undefined;
  }
  const created = deploy.item === undefined;
  const values: JsonObject = { item_id: itemId, created, ...(typeof url === "string" ? { url } : {}) } satisfies DeployValues;
  await fileItem(step, on, places.deploy, { answer: { item_id: itemId, type: deploy.type, created, ...(typeof url === "string" ? { url } : {}) } satisfies DeployAnswer });
  return completed(values);
}

async function settled(step: StepContext, call: Call, deploy: Deploy, finished: Reply): Promise<Final> {
  if (!finished.ok) return endOf(finished);
  return deployed(step, call, deploy, await body(finished));
}

export async function deployItem(step: StepContext): Promise<Final> {
  const subject = requireSubject(step);
  const deploy = deployOf(step);
  const folder = join(step.environment.catalog, ...payloadFolder(subject, payloadName(step.args)));
  const files = await payloadFiles(folder);
  if (!files.length) return failed(stepError(errors.payload_invalid, folder));
  const displayName = deploy.item === undefined ? textOf(step.args[names.display_name], names.display_name) : undefined;
  return withCall(step.environment, folder, async (call) => {
    const parts = files.map((file) => ({ [part.path]: file, [part.payload]: { [part.file]: file }, [part.payload_type]: part.inline }));
    const values = slotValues(deploy.operation, { workspace: deploy.workspace, item: deploy.item, display_name: displayName });
    const answer = await write(call, deploy.operation, values, { [deploy.operation.slots.parts!]: parts }, true);
    if (!answer.in_progress) return settled(step, call, deploy, answer);
    const operationId = answer.document.operation_id;
    if (typeof operationId !== "string") return uncertain(stepError(errors.uncertain));
    await step.record({ operation_id: operationId } satisfies DeployHandle);
    return settled(step, call, deploy, await waitOperation(call, deploy.operation, operationId));
  });
}

export async function settleDeploy(step: StepContext, ends: Ends): Promise<Final | Resume> {
  const deploy = deployOf(step);
  const handle: DeployHandle = step.handle();
  const operationId = handle.operation_id;
  if (typeof operationId !== "string") return uncertain(ends.unknown);
  const policy = lroPolicy();
  return withCall(step.environment, undefined, async (call): Promise<Final | Resume> => {
    const stateOperation = operationFor(operations.operation_state, false);
    const state = await read(call, stateOperation, slotValues(stateOperation, { operation: operationId }));
    if (!state.ok) return uncertain(ends.unknown);
    const value = await body(state);
    const current = isObject(value) ? value[policy.state_path] : undefined;
    if (policy.pending_values.some((pending) => pending === current)) {
      return { resume: async (resumed) => withCall(resumed.environment, undefined, async (again) => settled(resumed, again, deploy, await waitOperation(again, deploy.operation, operationId))) };
    }
    if (policy.failed_values.some((failure) => failure === current)) {
      const error = isObject(value) ? value[operationsConfig.operation_error_member] : undefined;
      const message = isObject(error) ? error[operationsConfig.message_member] : undefined;
      const failure = stepError(errors.operation_failed);
      return failed({ code: failure.code, message: typeof message === "string" ? message : failure.message });
    }
    if (!policy.succeeded_values.some((success) => success === current)) return uncertain(ends.unknown);
    if (deploy.item !== undefined) return deployed(step, call, deploy, undefined);
    const resultOperation = operationFor(operations.operation_result, false);
    const result = await read(call, resultOperation, slotValues(resultOperation, { operation: operationId }));
    if (!result.ok) return uncertain(ends.unknown);
    return deployed(step, call, deploy, await body(result));
  });
}
