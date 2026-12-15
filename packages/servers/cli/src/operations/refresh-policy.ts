import { classifyOperationState, shared, type OperationCorpus } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import { operationsConfig } from "./config.js";
import { operationFor } from "./table.js";
import { exact, word } from "./validation.js";

const schema = operationsConfig.refreshSchema;
const types = shared.contract.member_types;

function invalid(): never {
  refuse(errors.refresh_policy_invalid);
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function clientError(value: unknown): value is number {
  return positive(value) && value >= schema.client_error.minimum && value <= schema.client_error.maximum;
}

function words(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(word) && new Set(value).size === value.length;
}

function parse(raw: unknown) {
  if (!exact(raw, schema.root) || raw.document !== schema.document) invalid();
  const { request, history, correlation, history_completion: completion, not_refreshable: refused, daily_refresh_limit_status: limit, error_code_members: codes } = raw;
  if (!exact(request, schema.request) || !word(request.notify) || !exact(request.full, schema.full)) invalid();
  const { type, apply_policy, table } = request.full;
  if (!word(type) || typeof apply_policy !== "boolean" || !word(table)) invalid();
  if (!exact(history, schema.history)) invalid();
  const { top, latest_top, collection, id, request_id, refresh_type, exception } = history;
  if (!positive(top) || top <= 1 || latest_top !== 1 || !word(collection) || !word(id) || !word(request_id) || !word(refresh_type) || !word(exception)) invalid();
  if (!exact(completion, schema.history_completion)) invalid();
  const { state_path, pending_values, additional_failed_values } = completion;
  if (!word(state_path) || !words([id, request_id, refresh_type, state_path, exception]) || !words(pending_values) || !words(additional_failed_values)) invalid();
  if (!exact(correlation, schema.correlation) || (correlation.without_request_id !== schema.fallback && correlation.without_request_id !== schema.no_fallback)) invalid();
  const { case_sensitive, plain_types, full_types } = correlation;
  if (typeof case_sensitive !== "boolean" || !words(plain_types) || !words(full_types) || !words([...plain_types, ...full_types])) invalid();
  if (!exact(refused, schema.not_refreshable)) invalid();
  const { member, value, status, refused_status } = refused;
  if (!word(member) || typeof value !== "boolean" || !word(status) || !clientError(refused_status) || !clientError(limit) || refused_status === limit) invalid();
  if (!Array.isArray(codes) || !codes.length || !codes.every(words)) invalid();
  return {
    request: Object.freeze({ notify: request.notify, full: Object.freeze({ type, apply_policy, table }) }),
    history: Object.freeze({ top, latest_top, collection, id, request_id, refresh_type, exception }),
    completion: Object.freeze({ state_path, pending_values: Object.freeze(pending_values), additional_failed_values: Object.freeze(additional_failed_values) }),
    correlation: Object.freeze({ fallback: correlation.without_request_id === schema.fallback, case_sensitive, plain_types: Object.freeze(plain_types), full_types: Object.freeze(full_types) }),
    not_refreshable: Object.freeze({ member, value, status, refused_status }),
    daily_refresh_limit_status: limit,
    error_code_members: Object.freeze(codes.map(path => Object.freeze(path))),
  };
}

function resolveVariant(checked: CheckedOperations, policy: ReturnType<typeof parse>, personal: boolean) {
  const { operations, resolved } = checked;
  const start = operationFor(operations.start_refresh, personal);
  const run = resolved.get(start.id);
  const historyBinding = operationFor(operations.refresh_history, personal);
  const history = resolved.get(historyBinding.id);
  const model = resolved.get(operationFor(operations.read_model, personal).id);
  const recovery = run?.contract.recovery;
  if (!run || !history || !model || !recovery || run.contract.path !== history.contract.path ||
      run.contract.plane !== history.contract.plane || run.contract.plane !== model.contract.plane) invalid();
  const descriptor = (key: string) => run.slots.find(slot => slot.key === key)?.descriptor;
  const { request, completion, correlation, history: fields } = policy;
  if (!descriptor(start.slots.notify!)?.permitted_values?.includes(request.notify) ||
      !descriptor(start.slots.type!)?.permitted_values?.includes(request.full.type) ||
      descriptor(start.slots.apply_policy!)?.type !== types.boolean ||
      !descriptor(start.slots.objects!)?.items?.members?.some(m => m.name === request.full.table && m.type === types.string)) invalid();
  if (!history.slots.some(slot => slot.key === historyBinding.slots.top && slot.descriptor.type === types.integer)) invalid();
  const rows = history.contract.responseVariants[0]?.root?.members?.find(m => m.name === fields.collection && m.type === types.array)?.items?.members;
  const properties = model.contract.responseVariants[0]?.root?.members;
  if (!rows || !properties?.some(m => m.name === policy.not_refreshable.member && m.type === types.boolean)) invalid();
  const field = (name: string) => rows.find(m => m.name === name);
  if (field(fields.id)?.type !== types.integer || ![fields.request_id, fields.refresh_type, fields.exception, completion.state_path].every(name => field(name)?.type === types.string)) invalid();
  const ref = field(fields.refresh_type)?.enum_ref;
  const choices = ref === undefined ? undefined : history.enums.get(ref)?.choices.values;
  if (!choices || ![...correlation.plain_types, ...correlation.full_types].every(type => choices.includes(type))) invalid();
  const { succeededValues, failedValues } = recovery.read.completion;
  const failed = [...failedValues, ...completion.additional_failed_values];
  const all = [...completion.pending_values, ...succeededValues, ...failed];
  if (!succeededValues.length || !failedValues.length || !words(all)) invalid();
  const states = { state_path: completion.state_path, pending_values: completion.pending_values, succeeded_values: succeededValues, failed_values: failed };
  return Object.freeze({ header: recovery.header, classify: (entry: unknown) => classifyOperationState(states, entry) });
}

export async function loadRefreshPolicy(corpus: OperationCorpus, checked: CheckedOperations) {
  let raw: unknown;
  try { raw = JSON.parse(await corpus.catalog.readText(shared.corpus.refresh_execution, shared.limits.contract_max_bytes)); }
  catch { invalid(); }
  const policy = parse(raw);
  const workspace = resolveVariant(checked, policy, false);
  const personal = resolveVariant(checked, policy, true);
  return Object.freeze({ ...policy, variant: (mine: boolean) => mine ? personal : workspace });
}

export type RefreshPolicy = Awaited<ReturnType<typeof loadRefreshPolicy>>;
