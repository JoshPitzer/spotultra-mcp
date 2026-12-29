import { KEYS, catalogConfig, enumChoicesView, enumRefs, executionConfig, interleave, isLoaded, isObject, lifecycleConfig, refuse, requestsConfig, retiredError, secretInputMark, shared, sourcesConfig, valueSourceView, type CapabilityExecution, type CatalogEntry, type CatalogFilters, type JsonObject, type JsonValue } from "@spotultra/server-core";
import type { ApiOperationsRuntime } from "../runtime.js";
import { serverConfig } from "./config.js";
import { buildPlan, parsePlanRequest, planView, scopeDisagreement } from "../planning/index.js";
import { planningConfig } from "../planning/config.js";
import { plannedConditions } from "../runs/condition-sentences.js";
import { runsConfig } from "../runs/config.js";
import { operationChain } from "../planning/chain.js";
import { compactItems } from "./compact.js";
import { describeView } from "./describe-view.js";
import { formView } from "./form-view.js";
import { summaryItems } from "./summary.js";

export type ToolHandler = (runtime: ApiOperationsRuntime, request: JsonObject, signal: AbortSignal) => Promise<JsonObject> | JsonObject;

const { errors, result } = serverConfig;
const pathArgument = serverConfig.tools.find((tool) => tool.catalog_search !== undefined)?.catalog_search?.filter_arguments.path;
const names = planningConfig.arguments;
const executorNames = executionConfig.arguments;
const { statuses } = sourcesConfig;
const { members } = runsConfig;
const { value_sources: valueSourcesName } = serverConfig.form.form;

async function deprecatedEnumValues(runtime: ApiOperationsRuntime, contract: unknown): Promise<JsonObject> {
  const shown = await Promise.all(enumRefs(contract).map(async (ref) => [String(ref), enumChoicesView(await runtime.planning.enumChoices(ref)).deprecated_values] as const));
  return Object.fromEntries(shown.filter((entry): entry is readonly [string, JsonValue] => entry[1] !== undefined));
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
  return { [executorNames.plane]: selected.provider, [executorNames.id]: selected.reference_id, [executorNames.operation_sha256]: selected.contract_sha256 };
}

function executorReply(reply: CapabilityExecution): JsonObject {
  let value: unknown;
  try { value = JSON.parse(reply.text); } catch { refuse(errors.result_invalid); }
  if (!isObject(value)) refuse(errors.result_invalid);
  if (reply.outcome !== "refused") return { ...value, [result.execution_metrics]: { ...reply.metrics } };
  const { message, ...fields } = value;
  return {
    ...fields,
    [result.execution_metrics]: { ...reply.metrics },
    [members.sections.error]: { [members.error.code]: reply.code, [members.error.message]: typeof message === "string" ? message : interleave(errors.refused.message, [runsConfig.texts.refused_write]) },
  };
}

function calledEntry(runtime: ApiOperationsRuntime, reply: JsonObject, id?: unknown): CatalogEntry | undefined {
  return typeof id === "string" ? runtime.catalog.entry(id) : runtime.catalog.list().find((entry) => entry.provider === reply.plane && entry.reference_id === reply.id);
}

function withDeprecation(runtime: ApiOperationsRuntime, reply: JsonObject, id?: unknown): JsonObject {
  const found = calledEntry(runtime, reply, id);
  return found?.deprecated === undefined ? reply : { ...reply, [result.deprecated]: found.deprecated as unknown as JsonObject };
}

function withOutcomeNote(runtime: ApiOperationsRuntime, reply: JsonObject, id?: unknown): JsonObject {
  if (!isObject(reply[members.sections.error]) && reply.outcome !== lifecycleConfig.outcomes.failed && reply.stop_reason !== lifecycleConfig.stopReasons.ended_undecided) return reply;
  const note = calledEntry(runtime, reply, id)?.note;
  return note === undefined ? reply : { ...reply, [catalogConfig.replies.note]: note };
}

function withNote({ note }: CatalogEntry, reply: JsonObject): JsonObject {
  return note === undefined || isObject(reply[members.sections.error]) ? reply : { ...reply, [catalogConfig.replies.note]: note };
}

async function withValueSources(runtime: ApiOperationsRuntime, id: string, reply: JsonObject): Promise<JsonObject> {
  if (isObject(reply[members.sections.error])) return reply;
  const loaded = runtime.sources.operation(id);
  const form = isLoaded(loaded) ? await runtime.planning.form(id) : undefined;
  const choices = isLoaded(loaded) ? loaded.document[KEYS.choices] ?? [] : [];
  const mark = (member: string): JsonObject => { const when = form?.secretInput(member); return when === undefined ? {} : secretInputMark(when); };
  const view = valueSourceView(runtime.sources, id, choices.length && form !== undefined ? scopeDisagreement(choices, form) : undefined, mark);
  if (view.status !== statuses.available) return { ...reply, [valueSourcesName]: view };
  const { instructions: _superseded, ...current } = reply;
  return { ...current, [valueSourcesName]: view };
}

async function withChains(runtime: ApiOperationsRuntime, found: JsonObject): Promise<JsonObject> {
  if (runtime.sources.status === statuses.unavailable) return { ...found, [result.chains_unavailable]: runtime.sources.reason ?? null };
  const listed = found[result.compact.items];
  if (!Array.isArray(listed)) return found;
  const entries = runtime.catalog.list();
  const enabled = (operation: string) => runtime.planning.lookupEnabled(operation);
  const items = await Promise.all(listed.map(async (item) => isObject(item) && typeof item.id === "string" ? { ...item, ...await operationChain(runtime.sources, entries, item.id, enabled) } : item));
  return { ...found, [result.compact.items]: items };
}

export const operationHandlers: Readonly<Record<string, ToolHandler>> = {
  async operation_search(runtime, request) {
    const { [names.dimensions]: dimensions, [names.offset]: offset, [names.limit]: limit, [names.full]: full, ...filters } = request;
    const found = await runtime.catalog.search(dimensions, offset as number | undefined, limit as number | undefined, filters as CatalogFilters);
    const reply = await withChains(runtime, found);
    if (dimensions !== undefined) return compactItems(reply);
    return full === true || pathArgument === undefined || filters[pathArgument] === undefined ? reply : summaryItems(reply);
  },
  operation_hierarchy(runtime, request) {
    return runtime.catalog.hierarchy(request as CatalogFilters);
  },
  async operation_form(runtime, request) {
    const selected = live(runtime, request);
    return formView(withNote(selected, await withValueSources(runtime, selected.id, executorReply(await runtime.executor.form(operation(runtime, request))))));
  },
  async operation_describe(runtime, request) {
    const selected = entry(runtime, request);
    if (selected.retired !== undefined) return runtime.catalog.describe(selected.id);
    const [description, form] = await Promise.all([runtime.catalog.describe(selected.id), runtime.executor.form(operation(runtime, request))]);
    const { [requestsConfig.secrets.reply.secret_inputs]: secrets, ...shown } = await withValueSources(runtime, selected.id, executorReply(form));
    const deprecated = await deprecatedEnumValues(runtime, description.contract);
    return { ...(secrets === undefined ? {} : { [requestsConfig.secrets.reply.secret_inputs]: secrets }), ...describeView(description, shown, deprecated) };
  },
  async operation_plan(runtime, request) {
    const parsed = parsePlanRequest(request);
    const plan = await buildPlan(runtime.planning, parsed);
    return { ...planView(plan), ...plannedConditions(plan) };
  },
  async operation_run(runtime, request, signal) {
    return runtime.runner.handleWithInvocation(request, () => runtime.invocation(signal), signal);
  },
  async operation_result(runtime, request, signal) {
    return executorReply(await runtime.executor.read(request, await runtime.invocation(signal), signal));
  },
  async operation_call(runtime, request, signal) {
    const { [names.id]: id, [names.input]: input, [executorNames.resume_token]: resume_token, ...selection } = request;
    const target = resume_token !== undefined
      ? { [executorNames.resume_token]: resume_token }
      : { ...pinned(runtime, request), ...(input === undefined ? {} : { [executorNames.values]: input }) };
    const called = resume_token === undefined ? id : undefined;
    const reply = executorReply(await runtime.executor.send({ ...target, ...selection }, await runtime.invocation(signal), signal));
    return withOutcomeNote(runtime, withDeprecation(runtime, reply, called), called);
  },
};
