import { layoutConfig } from "../layout/config.js";
import { places } from "../layout/paths.js";
import { notFoundReply, read, withCall, write, type Call, type Reply } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, slotValues } from "../operations/table.js";
import { errors, stepError } from "../shared/errors.js";
import { completed, failed, requireSubject, uncertain, type Ends, type Final, type StepContext } from "../work/steps.js";
import { target, type Target } from "./common.js";
import { fileFailure, fileItem } from "./file-answers.js";
import { endOf } from "./ends.js";
import { payloadPath, plainPath } from "./payloads.js";

const names = operationsConfig.arguments;
const encoding = layoutConfig.encoding as BufferEncoding;

interface Upload {
  readonly on: Target;
  readonly path: string;
  readonly folder: string;
}

function uploadOf(step: StepContext): Upload {
  return { on: target(step), path: plainPath(step.args, names.path), folder: payloadPath(step.environment.catalog, requireSubject(step), step.args) };
}

async function onlyFile(step: StepContext, folder: string): Promise<string | undefined> {
  const files = await step.environment.payloads.parts(folder);
  return files.length === 1 ? files[0]!.file : undefined;
}

async function readFrom(call: Call, on: Target, path: string): Promise<Reply> {
  const operation = operationFor(call.operations.read_file, false);
  return read(call, operation, slotValues(operation, { ...on, path }));
}

export async function writeOneLakeFile(step: StepContext): Promise<Final> {
  const upload = uploadOf(step);
  const file = await onlyFile(step, upload.folder);
  if (file === undefined) return failed(stepError(errors.payload_invalid, upload.folder));
  return withCall(step.environment, upload.folder, async (call) => {
    const operation = operationFor(call.operations.upload_file, false);
    const answer = await write(call, operation, slotValues(operation, { ...upload.on, path: upload.path }), { [operation.slots.content!]: { [layoutConfig.payload_parts.file]: file } });
    if (!answer.ok) return endOf(answer);
    await fileItem(step, upload.on, places.upload, { answer: { path: upload.path } });
    return completed({ path: upload.path });
  });
}

export async function settleWrite(step: StepContext, ends: Ends): Promise<Final> {
  const upload = uploadOf(step);
  const file = await onlyFile(step, upload.folder);
  if (file === undefined) return uncertain(ends.unknown);
  return withCall(step.environment, undefined, async (call) => {
    const answer = await readFrom(call, upload.on, upload.path);
    if (!answer.ok) return notFoundReply(answer) ? failed(ends.not_made) : uncertain(ends.unknown);
    const written = await call.artifacts.bytes(answer.document);
    if (written === undefined) return uncertain(ends.unknown);
    return written.equals(await step.environment.payloads.bytes(upload.folder, file)) ? completed({ path: upload.path }) : failed(ends.not_made);
  });
}

function parsed(text: string): unknown {
  try { return JSON.parse(text); }
  catch { return text; }
}

export async function readOneLakeFile(step: StepContext): Promise<Final> {
  const on = target(step);
  const path = plainPath(step.args, names.path);
  return withCall(step.environment, undefined, async (call) => {
    const answer = await readFrom(call, on, path);
    if (!answer.ok) return fileFailure(step, on, places.file, answer);
    const content = await call.artifacts.bytes(answer.document);
    if (content === undefined) return failed(stepError(errors.operation_failed));
    await fileItem(step, on, places.file, { answer: parsed(content.toString(encoding)) });
    return completed({ path });
  });
}
