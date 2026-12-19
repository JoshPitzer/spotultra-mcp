import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { isGuid, places } from "../layout/paths.js";
import { body, read, waitOperation, withCall, write, type Call, type Reply } from "../operations/call.js";
import { exchange } from "../shared/config.js";
import { layoutConfig } from "../layout/config.js";
import { deployRoles, type DeployPolicy } from "../operations/deploy-policy.js";
import { operationsConfig } from "../operations/config.js";
import { type ConfiguredOperation, type Operations, operationFor, slotValues } from "../operations/table.js";
import { errors, refuse, stepError } from "../shared/errors.js";
import { textOf } from "../work/answers.js";
import { completed, failed, requireSubject, uncertain, type Ends, type Final, type Resume, type StepContext } from "../work/steps.js";
import { guidArgument, readFor } from "./common.js";
import { fileItem } from "./file-answers.js";
import { endOf } from "./ends.js";
import { payloadName, payloadPath } from "./payloads.js";

const names = operationsConfig.arguments;
const part = exchange.definition_part;

interface Deploy {
  readonly workspace: string;
  readonly type: string;
  readonly item: string | undefined;
  readonly operation: ConfiguredOperation;
  readonly format: string | undefined;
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
  const roles = typeof type === "string" ? deployRoles(step.environment.operations, type, step.environment.policies.deploy) : undefined;
  if (roles === undefined) refuse(errors.input_invalid, names.type);
  const item = step.args[names.item] === undefined ? undefined : guidArgument(step, names.item);
  const columns = item === undefined ? roles.create : roles.update;
  if (columns === undefined) refuse(errors.input_invalid, names.item);
  return { workspace, type: type as string, item, operation: operationFor(columns, false), format: roles.format };
}

function definitionOf(operation: ConfiguredOperation): boolean {
  return operation.slots.parts !== undefined;
}

export function checkDeploy(args: Readonly<Record<string, unknown>>, operations: Operations, policy: DeployPolicy): void {
  if (args[names.item] === undefined) textOf(args[names.display_name], names.display_name);
  const roles = typeof args[names.type] === "string" ? deployRoles(operations, args[names.type] as string, policy) : undefined;
  const columns = roles === undefined ? undefined : args[names.item] === undefined ? roles.create : roles.update;
  if (columns === undefined || definitionOf(operationFor(columns, false))) payloadName(args);
}

async function deployed(step: StepContext, call: Call, deploy: Deploy, result: unknown): Promise<Final> {
  const itemId = deploy.item ?? (isObject(result) ? result[call.policies.deploy.itemId] : undefined);
  if (!isGuid(itemId)) return failed(stepError(errors.operation_failed));
  const on = { workspace: deploy.workspace, item: itemId };
  let url: unknown;
  if (deploy.type === exchange.kinds.report) {
    const report = await readFor(call, call.operations.read_report, on);
    const value = report.ok ? await body(call, report) : undefined;
    url = isObject(value) ? value[exchange.members.report_url] : undefined;
  }
  const created = deploy.item === undefined;
  const values: JsonObject = { item_id: itemId, created, ...(typeof url === "string" ? { url } : {}) } satisfies DeployValues;
  await fileItem(step, on, places.deploy, { answer: { item_id: itemId, type: deploy.type, created, ...(typeof url === "string" ? { url } : {}) } satisfies DeployAnswer });
  return completed(values);
}

async function settled(step: StepContext, call: Call, deploy: Deploy, finished: Reply): Promise<Final> {
  if (!finished.ok) return endOf(finished);
  return deployed(step, call, deploy, await body(call, finished));
}

export async function deployItem(step: StepContext): Promise<Final> {
  const subject = requireSubject(step);
  const deploy = deployOf(step);
  const defined = definitionOf(deploy.operation);
  const folder = defined ? payloadPath(step.environment.catalog, subject, step.args) : undefined;
  const files = folder === undefined ? [] : await step.environment.payloads.parts(folder);
  if (folder !== undefined && !files.length) return failed(stepError(errors.payload_invalid, folder));
  const displayName = deploy.item === undefined ? textOf(step.args[names.display_name], names.display_name) : undefined;
  return withCall(step.environment, folder, async (call) => {
    const parts = files.map((stored) => ({ [part.path]: stored.path, [part.payload]: { [layoutConfig.payload_parts.file]: stored.file }, [part.payload_type]: part.inline }));
    const values = slotValues(deploy.operation, { workspace: deploy.workspace, item: deploy.item, display_name: displayName, format: deploy.format });
    const answer = await write(call, deploy.operation, values, defined ? { [deploy.operation.slots.parts!]: parts } : undefined, true);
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
  return withCall(step.environment, undefined, async (call): Promise<Final | Resume> => {
    const stateOperation = call.operationStatus.status;
    const state = await read(call, stateOperation, slotValues(stateOperation, { operation: operationId }));
    if (!state.ok) return uncertain(ends.unknown);
    const value = await body(call, state);
    const current = call.operationStatus.classify(value);
    if (current === "pending") {
      return { resume: async (resumed) => withCall(resumed.environment, undefined, async (again) => settled(resumed, again, deploy, await waitOperation(again, deploy.operation, operationId))) };
    }
    if (current === "failed") {
      const message = call.policies.deploy.failureMessage.reduce<unknown>((node, field) => isObject(node) ? node[field] : undefined, value);
      const failure = stepError(errors.operation_failed);
      return failed({ code: failure.code, message: typeof message === "string" ? message : failure.message });
    }
    if (current !== "succeeded") return uncertain(ends.unknown);
    if (deploy.item !== undefined) return deployed(step, call, deploy, undefined);
    const resultOperation = call.operationStatus.result;
    const result = await read(call, resultOperation, slotValues(resultOperation, { operation: operationId }));
    if (!result.ok) return uncertain(ends.unknown);
    return deployed(step, call, deploy, await body(call, result));
  });
}
