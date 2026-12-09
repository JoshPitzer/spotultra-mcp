import { ApiOperationsError, KEYS, enumChoicesView, enumRefs, executionConfig, isLoaded, isObject, requestsConfig, retiredError, secretInputMark, shared, sourcesConfig, valueSourceView, type CapabilityExecution, type CatalogEntry, type CatalogFilters, type JsonObject, type JsonValue } from "@spotultra/server-core";
import type { ApiOperationsRuntime } from "../runtime.js";
import { serverConfig } from "./config.js";
import { buildPlan, parsePlanRequest, planView, scopeDisagreement } from "../planning/index.js";
import { planningConfig } from "../planning/config.js";
import { plannedConditions } from "../runs/condition-sentences.js";

export type ToolHandler = (runtime: ApiOperationsRuntime, request: JsonObject, signal: AbortSignal) => Promise<JsonObject> | JsonObject;

const { errors } = serverConfig;
const names = planningConfig.arguments;
const executorNames = executionConfig.arguments;
const { statuses } = sourcesConfig;

async function deprecatedEnumValues(runtime: ApiOperationsRuntime, contract: unknown): Promise<JsonObject> {
  const shown = await Promise.all(enumRefs(contract).map(async (ref) => [String(ref), enumChoicesView(await runtime.planning.enumChoices(ref)).deprecated_values] as const));
  return Object.fromEntries(shown.filter((entry): entry is readonly [string, JsonValue] => entry[1] !== undefined));
}

function refuse(error: { readonly code: string; readonly message: string }): never {
  throw new ApiOperationsError(error.code, error.message);
}

function entry(runtime: ApiOperationsRuntime, request: JsonObject): CatalogEntry {
  const id = request[names.id];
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
  return { [executorNames.plane]: selected.provider, [executorNames.id]: selected.reference_id };
}

function pinned(runtime: ApiOperationsRuntime, request: JsonObject): JsonObject {
  const selected = live(runtime, request);
  if (request[executorNames.operation_sha256] !== selected.contract_sha256) refuse(errors.schema_changed);
  return { [executorNames.plane]: selected.provider, [executorNames.id]: selected.reference_id, [executorNames.operation_sha256]: selected.contract_sha256 };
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

function withDeprecation(runtime: ApiOperationsRuntime, reply: JsonObject, id?: unknown): JsonObject {
  const found = typeof id === "string" ? runtime.catalog.entry(id) : runtime.catalog.list().find((entry) => entry.provider === reply.plane && entry.reference_id === reply.id);
  return found?.deprecated === undefined ? reply : { ...reply, deprecated: found.deprecated as unknown as JsonObject };
}

async function withValueSources(runtime: ApiOperationsRuntime, id: string, reply: JsonObject): Promise<JsonObject> {
  if (isObject(reply.error)) return reply;
  const loaded = runtime.sources.operation(id);
  const form = isLoaded(loaded) ? await runtime.planning.form(id) : undefined;
  const choices = isLoaded(loaded) ? loaded.document[KEYS.choices] ?? [] : [];
  const mark = (member: string): JsonObject => { const when = form?.secretInput?.(member); return when === undefined ? {} : secretInputMark(when); };
  const view = valueSourceView(runtime.sources, id, choices.length && form !== undefined ? scopeDisagreement(choices, form) : undefined, mark);
  if (view.status !== statuses.available) return { ...reply, value_sources: view };
  const { instructions: _superseded, ...current } = reply;
  return { ...current, value_sources: view };
}

function withGaps(runtime: ApiOperationsRuntime, found: JsonObject): JsonObject {
  return runtime.gaps.status === statuses.unavailable ? { ...found, capability_gaps_unavailable: runtime.gaps.reason ?? null } : found;
}

export const operationHandlers: Readonly<Record<string, ToolHandler>> = {
  async operation_search(runtime, request) {
    const { [names.query]: query, [names.offset]: offset, [names.limit]: limit, ...filters } = request;
    const found = await runtime.catalog.search(query as string | undefined, offset as number | undefined, limit as number | undefined, filters as CatalogFilters);
    return withGaps(runtime, found);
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
    const { [requestsConfig.secrets.reply.secret_inputs]: secrets, ...shown } = await withValueSources(runtime, selected.id, executorReply(form));
    const deprecated = await deprecatedEnumValues(runtime, description.contract);
    return { ...(secrets === undefined ? {} : { [requestsConfig.secrets.reply.secret_inputs]: secrets }), ...description, operation_sha256: selected.contract_sha256, form: shown, ...(Object.keys(deprecated).length === 0 ? {} : { deprecated_values: deprecated }) };
  },
  async operation_plan(runtime, request) {
    const parsed = parsePlanRequest(request);
    const plan = await buildPlan(runtime.planning, parsed);
    return { ...planView(plan, parsed), ...plannedConditions(plan) };
  },
  async operation_run(runtime, request, signal) {
    return runtime.runner.handleWithInvocation === undefined
      ? runtime.runner.handle(request, await runtime.invocation(signal), signal)
      : runtime.runner.handleWithInvocation(request, () => runtime.invocation(signal), signal);
  },
  async operation_compose(runtime, request, signal) {
    const { [names.id]: id, [executorNames.operation_sha256]: operation_sha256, [names.input]: input, ...selection } = request;
    const target = { ...pinned(runtime, request), [executorNames.values]: input, ...selection };
    return withDeprecation(runtime, executorReply(await runtime.executor.compose(target, await runtime.invocation(signal), signal)), id);
  },
  async operation_send(runtime, request, signal) {
    const { [names.id]: id, [executorNames.operation_sha256]: operation_sha256, [names.input]: input, [executorNames.digest]: digest, [executorNames.resume_token]: resume_token, ...selection } = request;
    let target: JsonObject;
    if (digest !== undefined) target = { [executorNames.digest]: digest };
    else if (resume_token !== undefined) target = { [executorNames.resume_token]: resume_token };
    else target = { ...pinned(runtime, request), ...(input === undefined ? {} : { [executorNames.values]: input }) };
    return withDeprecation(runtime, executorReply(await runtime.executor.send({ ...target, ...selection }, await runtime.invocation(signal), signal)), digest === undefined && resume_token === undefined ? id : undefined);
  },
  async operation_result(runtime, request, signal) {
    return executorReply(await runtime.executor.read(request, await runtime.invocation(signal), signal));
  },
  async operation_call(runtime, request, signal) {
    const { [names.id]: id, [executorNames.operation_sha256]: operation_sha256, [names.input]: input, ...selection } = request;
    const target = { ...pinned(runtime, request), [executorNames.values]: input, ...selection };
    return withDeprecation(runtime, executorReply(await runtime.executor.send(target, await runtime.invocation(signal), signal)), id);
  },
};
