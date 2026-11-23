import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isObject, randomHex, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { isGuid, places, plainSegments, rawFolder } from "../layout/paths.js";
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

interface PartFile {
  readonly path: string;
  readonly segments: readonly string[];
  readonly bytes: Buffer;
}

const encoding = part.encoding as BufferEncoding;

function partOf(value: unknown): PartFile | undefined {
  if (!isObject(value) || value[part.payload_type] !== part.inline) return undefined;
  const path = value[part.path];
  const payload = value[part.payload];
  if (typeof path !== "string" || typeof payload !== "string" || payload === "") return undefined;
  const segments = plainSegments(path);
  if (segments === undefined) return undefined;
  const bytes = Buffer.from(payload, encoding);
  return bytes.toString(encoding) === payload ? { path, segments, bytes } : undefined;
}

function partsOf(args: Readonly<Record<string, unknown>>): readonly PartFile[] {
  const given = args[names.parts];
  const parts = Array.isArray(given) ? given.map(partOf) : [];
  if (parts.length === 0 || parts.some((entry) => entry === undefined)) refuse(errors.input_invalid, names.parts);
  return parts as PartFile[];
}

export function checkDeploy(args: Readonly<Record<string, unknown>>): void {
  if (args[names.item] === undefined) textOf(args[names.display_name], names.display_name);
  partsOf(args);
}

async function staged(root: string, files: readonly PartFile[]): Promise<JsonObject[]> {
  for (const file of files) {
    const target = join(root, ...file.segments);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.bytes);
  }
  return files.map((file) => ({ [part.path]: file.path, [part.payload]: { [part.file]: file.segments.join(layoutConfig.path_separator) }, [part.payload_type]: part.inline }));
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
  requireSubject(step);
  const deploy = deployOf(step);
  const files = partsOf(step.args);
  const displayName = deploy.item === undefined ? textOf(step.args[names.display_name], names.display_name) : undefined;
  const folder = rawFolder(randomHex(layoutConfig.raw_folder_bytes));
  try {
    const root = await step.environment.downloads.make(folder);
    const parts = await staged(root, files);
    return await withCall(step.environment, root, async (call) => {
      const values = slotValues(deploy.operation, { workspace: deploy.workspace, item: deploy.item, display_name: displayName });
      const answer = await write(call, deploy.operation, values, { [deploy.operation.slots.parts!]: parts }, true);
      if (!answer.in_progress) return settled(step, call, deploy, answer);
      const operationId = answer.document.operation_id;
      if (typeof operationId !== "string") return uncertain(stepError(errors.uncertain));
      await step.record({ operation_id: operationId } satisfies DeployHandle);
      return settled(step, call, deploy, await waitOperation(call, deploy.operation, operationId));
    });
  } finally {
    await step.environment.downloads.remove(folder);
  }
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
