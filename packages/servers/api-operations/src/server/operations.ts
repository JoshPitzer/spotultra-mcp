import type { CatalogEntry, CatalogFilters } from "../catalog/index.js";
import type { CapabilityExecution } from "../ports/index.js";
import type { ApiOperationsRuntime } from "../runtime.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { isObject } from "../shared/json.js";
import type { JsonObject } from "../shared/json.js";
import { serverConfig } from "./config.js";

export type ToolHandler = (runtime: ApiOperationsRuntime, request: JsonObject, signal: AbortSignal) => Promise<JsonObject> | JsonObject;

const { errors } = serverConfig;

function refuse(error: { readonly code: string; readonly message: string }): never {
  throw new ApiOperationsError(error.code, error.message);
}

function entry(runtime: ApiOperationsRuntime, request: JsonObject): CatalogEntry {
  const id = request.id;
  if (typeof id !== "string") refuse({ code: shared.codes.input_invalid, message: errors.field_missing.message });
  return runtime.catalog.entry(id);
}

function operation(runtime: ApiOperationsRuntime, request: JsonObject): JsonObject {
  const selected = entry(runtime, request);
  return { plane: selected.provider, id: selected.reference_id };
}

function pinned(runtime: ApiOperationsRuntime, request: JsonObject): JsonObject {
  const selected = entry(runtime, request);
  if (request.operation_sha256 !== selected.contract_sha256) refuse(errors.schema_changed);
  return { plane: selected.provider, id: selected.reference_id, operation_sha256: selected.contract_sha256 };
}

function executorReply(reply: CapabilityExecution): JsonObject {
  let value: unknown;
  try { value = JSON.parse(reply.text); } catch { refuse(errors.result_invalid); }
  if (!isObject(value)) refuse(errors.result_invalid);
  if (reply.outcome !== "refused") return { ...value, execution_metrics: { ...reply.metrics } };
  const { message, ...fields } = value;
  return {
    ...fields,
    execution_metrics: { ...reply.metrics },
    error: { code: reply.code ?? errors.refused.code, message: typeof message === "string" ? message : errors.refused.message },
  };
}

export const operationHandlers: Readonly<Record<string, ToolHandler>> = {
  operation_search(runtime, request) {
    const { query, offset, limit, ...filters } = request;
    return runtime.catalog.search(query as string | undefined, offset as number | undefined, limit as number | undefined, filters as CatalogFilters);
  },
  operation_hierarchy(runtime, request) {
    return runtime.catalog.hierarchy(request as CatalogFilters);
  },
  async operation_form(runtime, request) {
    return executorReply(await runtime.executor.form(operation(runtime, request)));
  },
  async operation_describe(runtime, request) {
    const selected = entry(runtime, request);
    const [description, form] = await Promise.all([runtime.catalog.describe(selected.id), runtime.executor.form(operation(runtime, request))]);
    return { ...description, operation_sha256: selected.contract_sha256, form: executorReply(form) };
  },
  async operation_compose(runtime, request, signal) {
    const { id, operation_sha256, input, ...selection } = request;
    const target = { ...pinned(runtime, request), values: input, ...selection };
    return executorReply(await runtime.executor.compose(target, await runtime.invocation(signal), signal));
  },
  async operation_send(runtime, request, signal) {
    const { id, operation_sha256, input, digest, resume_token, ...selection } = request;
    let target: JsonObject;
    if (digest !== undefined) target = { digest };
    else if (resume_token !== undefined) target = { resume_token };
    else target = { ...pinned(runtime, request), ...(input === undefined ? {} : { values: input }) };
    return executorReply(await runtime.executor.send({ ...target, ...selection }, await runtime.invocation(signal), signal));
  },
  async operation_call(runtime, request, signal) {
    const { id, operation_sha256, input, ...selection } = request;
    const target = { ...pinned(runtime, request), values: input, ...selection };
    return executorReply(await runtime.executor.send(target, await runtime.invocation(signal), signal));
  },
};
