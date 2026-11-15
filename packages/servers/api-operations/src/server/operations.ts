import type { CatalogEntry, CatalogFilters } from "../catalog/index.js";
import type { CapabilityExecution } from "../ports/index.js";
import type { ApiOperationsRuntime } from "../runtime.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { isObject } from "../shared/json.js";
import type { JsonObject } from "../shared/json.js";
import { serverConfig } from "./config.js";
import { gapView, valueSourceView } from "../sources/index.js";
import { buildPlan, parsePlanRequest, planView } from "../planning/index.js";
import { retiredError } from "../catalog/retired.js";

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

function live(runtime: ApiOperationsRuntime, request: JsonObject): CatalogEntry {
  const selected = entry(runtime, request);
  if (selected.retired !== undefined) throw retiredError(selected.id, selected.retired);
  return selected;
}

function operation(runtime: ApiOperationsRuntime, request: JsonObject): JsonObject {
  const selected = live(runtime, request);
  return { plane: selected.provider, id: selected.reference_id };
}

function pinned(runtime: ApiOperationsRuntime, request: JsonObject): JsonObject {
  const selected = live(runtime, request);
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

function withValueSources(runtime: ApiOperationsRuntime, id: string, reply: JsonObject): JsonObject {
  if (isObject(reply.error)) return reply;
  const view = valueSourceView(runtime.sources, id);
  if (view.status !== "available") return { ...reply, value_sources: view };
  const { instructions: _superseded, ...current } = reply;
  return { ...current, value_sources: view };
}

function operationName(runtime: ApiOperationsRuntime, id: string): string {
  try { return runtime.catalog.entry(id).operation; } catch { return id; }
}

function withGaps(runtime: ApiOperationsRuntime, query: string, found: JsonObject): JsonObject {
  const matched = query.length ? runtime.gaps.match(query) : [];
  const items = Array.isArray(found.items) ? found.items.map((item) => {
    const id = isObject(item) && typeof item.id === "string" ? item.id : undefined;
    const notFor = id === undefined ? [] : runtime.gaps.notFor(id).filter((entry) => matched.some((gap) => gap.id === entry.gap.id));
    return notFor.length && isObject(item) ? { ...item, not_for: notFor.map((entry) => ({ gap: entry.gap.id, capability: entry.gap.capability, is: entry.is })) } : item;
  }) : found.items;
  return {
    ...(matched.length ? { capability_gaps: matched.map((gap) => gapView(gap, (id) => operationName(runtime, id))) } : {}),
    ...found, items: items ?? null,
    ...(runtime.gaps.status === "unavailable" ? { capability_gaps_unavailable: runtime.gaps.reason ?? null } : {}),
  };
}

export const operationHandlers: Readonly<Record<string, ToolHandler>> = {
  async operation_search(runtime, request) {
    const { query, offset, limit, ...filters } = request;
    const found = await runtime.catalog.search(query as string | undefined, offset as number | undefined, limit as number | undefined, filters as CatalogFilters);
    return withGaps(runtime, typeof query === "string" ? query : "", found);
  },
  operation_hierarchy(runtime, request) {
    return runtime.catalog.hierarchy(request as CatalogFilters);
  },
  async operation_form(runtime, request) {
    return withValueSources(runtime, live(runtime, request).id, executorReply(await runtime.executor.form(operation(runtime, request))));
  },
  async operation_describe(runtime, request) {
    const selected = entry(runtime, request);
    if (selected.retired !== undefined) return runtime.catalog.describe(selected.id);
    const [description, form] = await Promise.all([runtime.catalog.describe(selected.id), runtime.executor.form(operation(runtime, request))]);
    return { ...description, operation_sha256: selected.contract_sha256, form: withValueSources(runtime, selected.id, executorReply(form)) };
  },
  async operation_plan(runtime, request) {
    return planView(await buildPlan(runtime.planning, parsePlanRequest(request)), (id) => operationName(runtime, id));
  },
  async operation_run(runtime, request, signal) {
    return runtime.runner.handle(request, await runtime.invocation(signal), signal);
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
  async operation_result(runtime, request, signal) {
    return executorReply(await runtime.executor.read(request, await runtime.invocation(signal)));
  },
  async operation_call(runtime, request, signal) {
    const { id, operation_sha256, input, ...selection } = request;
    const target = { ...pinned(runtime, request), values: input, ...selection };
    return executorReply(await runtime.executor.send(target, await runtime.invocation(signal), signal));
  },
};
