import { classifyOperationState, contractsConfig, shared, type OperationCorpus } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import { operationsConfig } from "./config.js";
import { checkRefreshDetail } from "./refresh-detail.js";
import { operationFor, type Columns } from "./table.js";
import { exact, word } from "./validation.js";

const schema = operationsConfig.refreshSchema;
const { closed_keys: keys, refresh_roles: roles } = contractsConfig.grammar;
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

function owner(checked: CheckedOperations, columns: Columns, role: string, fields: readonly string[]) {
  if (!columns?.workspace || !columns.personal) invalid();
  const workspace = checked.resolved.get(columns.workspace.id)?.contract;
  const personal = checked.resolved.get(columns.personal.id)?.contract;
  if (!workspace || !personal || workspace.plane !== personal.plane || workspace.host !== personal.host ||
      workspace.spotultraId === personal.spotultraId) invalid();
  const declaration = workspace.sourceDocument.refresh;
  const reference = personal.sourceDocument.refresh;
  if (!exact(declaration, fields) || declaration.role !== role ||
      !exact(reference, keys.refresh_reference) || reference.role !== role || !exact(reference.from, keys.refresh_from) ||
      reference.from.plane !== workspace.plane || reference.from.spotultra_id !== workspace.spotultraId) invalid();
  return declaration;
}

function parse(checked: CheckedOperations) {
  const { read_model, start_refresh, refresh_history } = checked.operations;
  const { member, value } = owner(checked, read_model, roles.model, keys.refresh_model);
  const { request, not_refreshable: refused, daily_refresh_limit_status: limit } = owner(checked, start_refresh, roles.start, keys.refresh_start);
  const { history, correlation, history_completion: completion, error_code_members: codes } = owner(checked, refresh_history, roles.history, keys.refresh_history);
  if (!exact(request, keys.refresh_request) || !word(request.notify) || !exact(request.full, keys.refresh_full)) invalid();
  const { type, apply_policy, table } = request.full;
  if (!word(type) || typeof apply_policy !== "boolean" || !word(table)) invalid();
  if (!exact(history, keys.refresh_fields)) invalid();
  const { top, latest_top, collection, id, request_id, refresh_type, exception } = history;
  if (!positive(top) || top <= 1 || latest_top !== 1 || !word(collection) || !word(id) || !word(request_id) || !word(refresh_type) || !word(exception)) invalid();
  if (!exact(completion, keys.refresh_completion)) invalid();
  const { state_path, pending_values, additional_failed_values } = completion;
  if (!word(state_path) || !words([id, request_id, refresh_type, state_path, exception]) || !words(pending_values) || !words(additional_failed_values)) invalid();
  if (!exact(correlation, keys.refresh_correlation) || (correlation.without_request_id !== schema.fallback && correlation.without_request_id !== schema.no_fallback)) invalid();
  const { case_sensitive, plain_types, full_types } = correlation;
  if (typeof case_sensitive !== "boolean" || !words(plain_types) || !words(full_types) || !words([...plain_types, ...full_types])) invalid();
  if (!exact(refused, keys.refresh_refusal)) invalid();
  const { status, refused_status } = refused;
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

async function resolveVariant(corpus: OperationCorpus, checked: CheckedOperations, policy: ReturnType<typeof parse>, personal: boolean) {
  const { operations, resolved } = checked;
  const start = operationFor(operations.start_refresh, personal);
  const run = resolved.get(start.id);
  const historyBinding = operationFor(operations.refresh_history, personal);
  const history = resolved.get(historyBinding.id);
  const model = resolved.get(operationFor(operations.read_model, personal).id);
  const recovery = run?.contract.recovery;
  const provider = checked.identities.get(start.id)?.plane;
  if (!run || !history || !model || !recovery || !provider || run.contract.path !== history.contract.path ||
      run.contract.host !== history.contract.host || run.contract.host !== model.contract.host ||
      !run.contract.path.startsWith(model.contract.path + shared.paths.separator) ||
      run.contract.method !== shared.http.methods.post || history.contract.method !== shared.http.methods.get || model.contract.method !== shared.http.methods.get ||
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
  await checkRefreshDetail(corpus, provider, run.contract, [...completion.pending_values, ...completion.additional_failed_values]);
  const states = { state_path: completion.state_path, pending_values: completion.pending_values, succeeded_values: succeededValues, failed_values: failed };
  return Object.freeze({ header: recovery.header, classify: (entry: unknown) => classifyOperationState(states, entry) });
}

export async function loadRefreshPolicy(corpus: OperationCorpus, checked: CheckedOperations) {
  const policy = parse(checked);
  const [workspace, personal] = await Promise.all([resolveVariant(corpus, checked, policy, false), resolveVariant(corpus, checked, policy, true)]);
  return Object.freeze({ ...policy, variant: (mine: boolean) => mine ? personal : workspace });
}

export type RefreshPolicy = Awaited<ReturnType<typeof loadRefreshPolicy>>;
