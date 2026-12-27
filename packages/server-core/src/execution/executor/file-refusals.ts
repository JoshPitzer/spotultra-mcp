import type { LocalFile } from "../../ports/index.js";
import { RequestCompositionError } from "../../requests/index.js";
import { shared } from "../../shared/config.js";
import { ApiOperationsError } from "../../shared/errors.js";
import type { FillingWriter } from "../content.js";
import { OperationExecutorError } from "../errors.js";
import { executorConfig } from "./config.js";

const codes = executorConfig.codes;
const messages = executorConfig.files.messages;

export function changed(): never {
  throw new OperationExecutorError(shared.codes.file_changed, { message: messages.changed });
}

export function refuseAbsent(filling: FillingWriter | undefined, slot: string, file: LocalFile): void {
  const absent = filling?.absent() ?? [];
  if (absent.length) throw new OperationExecutorError(codes.file_reference_invalid, { slot, file: file.path, absent, message: messages.fill_absent });
}

export function refuseRead(error: unknown, slot: string, malformed: string, signal?: AbortSignal): never {
  if (error instanceof OperationExecutorError || error instanceof RequestCompositionError || signal?.aborted) throw error;
  if (error instanceof ApiOperationsError && error.code === shared.codes.file_changed) changed();
  if (error instanceof ApiOperationsError) throw new OperationExecutorError(codes.file_reference_invalid, { ...error.details, slot, message: error.message });
  throw new OperationExecutorError(codes.file_reference_invalid, { slot, message: error instanceof TypeError || error instanceof SyntaxError ? malformed : messages.unreadable });
}
