import { addressParts, classifyOperationState, contractsConfig, isLoaded, pattern, requestMember, shared, type OperationCorpus } from "@spotultra/server-core";
import { sharedConfig } from "../shared/config.js";
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import type { ConfiguredOperation } from "./table.js";
import { exact, word } from "./validation.js";
import { operationsConfig } from "./config.js";

type JobType = { readonly job_type: string; readonly parameter_type: string | null };

const schema = operationsConfig.jobSchema;

const utc = pattern(schema.utc);
const zoned = pattern(schema.zone);
const grammar = contractsConfig.grammar;
const { closed_keys: keys, job_roles: roles } = grammar;

function invalid(): never {
  refuse(errors.job_policy_invalid);
}

function boundOperation(corpus: OperationCorpus, checked: CheckedOperations, binding: ConfiguredOperation, method: string) {
  const resolved = checked.resolved.get(binding.id);
  const identity = checked.identities.get(binding.id);
  if (!resolved || !identity) invalid();
  const { contract } = resolved;
  let entry;
  try { entry = corpus.catalog.entry(binding.id); } catch { invalid(); }
  if (entry.retired || entry.id !== binding.id || entry.provider !== identity.plane || entry.reference_id !== identity.id ||
      entry.contract_sha256 !== identity.operation_sha256 || contract.spotultraId !== identity.id || contract.plane !== entry.plane ||
      contract.method !== method || entry.method !== method || contract.host !== entry.host ||
      contract.path !== binding.path || contract.operation !== binding.name) invalid();
  return resolved;
}

function parse(run: unknown, list: unknown, detail: unknown, supported: readonly string[], allowed: readonly unknown[]) {
  if (!exact(run, keys.job_run) || run.role !== roles.run || !exact(list, keys.job_list) || list.role !== roles.list ||
      !exact(detail, keys.job_detail) || detail.role !== roles.detail || !supported.length) invalid();
  const { job_types, execution } = run;
  if (!exact(job_types, supported) || !exact(execution, keys.job_execution)) invalid();
  const types: Record<string, JobType> = {};
  for (const item of supported) {
    const spec = job_types[item];
    if (!exact(spec, keys.job_type)) invalid();
    const { job_type, parameter_type } = spec;
    if (!word(job_type) || !allowed.includes(job_type) || !(parameter_type === null || word(parameter_type))) invalid();
    types[item] = Object.freeze({ job_type, parameter_type });
  }
  if (new Set(Object.values(types).map(item => item.job_type)).size !== supported.length) invalid();
  const { parameters, value, type } = execution;
  if (!word(parameters) || !word(value) || !word(type) || value === type) invalid();
  const { start, unqualified_start_suffix: suffix } = list;
  const { id, failure_message } = detail;
  if (!word(id) || !word(start) || id === start || typeof failure_message !== "string" ||
      typeof suffix !== "string" || !utc.test(suffix)) invalid();
  const message = failure_message.split(shared.addresses.member_separator);
  if (!message.every(word)) invalid();
  return {
    types: Object.freeze(types), execution: Object.freeze({ parameters, value, type }), id, start, message: Object.freeze(message),
    startTime(raw: unknown) {
      return typeof raw === "string" ? Date.parse(zoned.test(raw) ? raw : raw + suffix) : Number.NaN;
    },
  };
}

export async function loadJobPolicy(corpus: OperationCorpus, checked: CheckedOperations) {
  const supported = sharedConfig.tools.find(tool => tool.key === schema.tool)?.input_schema.properties.type?.enum ?? [];
  const { operations } = checked;
  if (!operations.run_job?.workspace || !operations.job_instance?.workspace || !operations.job_instances?.workspace) invalid();
  const binding = operations.run_job.workspace;
  const run = boundOperation(corpus, checked, binding, shared.http.methods.post);
  const detail = boundOperation(corpus, checked, operations.job_instance.workspace, shared.http.methods.get);
  const history = boundOperation(corpus, checked, operations.job_instances.workspace, shared.http.methods.get);
  const contracts = [run.contract, history.contract, detail.contract];
  if (new Set(contracts.map(contract => contract.spotultraId)).size !== contracts.length ||
      contracts.some(contract => contract.host !== run.contract.host || contract.plane !== run.contract.plane)) invalid();
  const layer = corpus.sources.operation(binding.id);
  if (!isLoaded(layer)) invalid();
  const source = layer.document.members.find(member => member.member === requestMember(binding.slots.job_type!))?.source;
  if (!source || !("values" in source) || !Array.isArray(source.values) ||
      !run.slots.some(slot => slot.key === binding.slots.execution && slot.descriptor.type === shared.contract.member_types.object)) invalid();
  const policy = parse(run.contract.sourceDocument.job, history.contract.sourceDocument.job, detail.contract.sourceDocument.job, supported, source.values);
  const reads = run.contract.responseVariants.flatMap(({ status, lifecycle }) =>
    status === contractsConfig.bounds.accepted_status && lifecycle.kind === grammar.lifecycle_kinds.accepted_with_reconciliation_read &&
    "reads" in lifecycle ? lifecycle.reads ?? [] : []);
  const polls = reads.filter(r => r.disposition === grammar.dispositions.poll);
  const listings = reads.filter(r => r.disposition === grammar.dispositions.accepted_untrackable);
  const poll = polls[0];
  const listing = listings[0];
  if (polls.length !== 1 || !poll?.completion || poll.spotultraId !== detail.contract.spotultraId || poll.plane !== detail.contract.plane ||
      listings.length !== 1 || !listing || listing.spotultraId !== history.contract.spotultraId || listing.plane !== history.contract.plane) invalid();
  for (const key of [operationsConfig.arguments.workspace, operationsConfig.arguments.item]) {
    if (!poll.bindings.some(link => link.from === binding.slots[key] && link.to === operations.job_instance.workspace.slots[key]) ||
        !listing.bindings.some(link => link.from === binding.slots[key] && link.to === operations.job_instances.workspace.slots[key])) invalid();
  }
  const { path, pendingValues, succeededValues, failedValues } = poll.completion;
  const { section, path: status } = addressParts(path);
  if (section !== shared.addresses.locations.response || !word(status)) invalid();
  const all = [...pendingValues, ...succeededValues, ...failedValues];
  if (!pendingValues.length || !succeededValues.length || !failedValues.length || !all.every(word) || new Set(all).size !== all.length) invalid();
  const list = history.contract.responseVariants[0];
  const collection = list?.pagination?.collectionPath;
  const rows = list?.root?.members?.find(member => member.name === collection)?.items?.members;
  const fields = detail.contract.responseVariants[0]?.root?.members;
  if (!collection || !rows || !fields || history.contract.responseVariants.length !== 1 || detail.contract.responseVariants.length !== 1) invalid();
  const names = [policy.id, policy.start, policy.message.join(shared.addresses.member_separator), status];
  if (new Set(names).size !== names.length) invalid();
  const ref = fields.find(field => field.name === status)?.enum_ref;
  if (ref === undefined || rows.find(field => field.name === status)?.enum_ref !== ref) invalid();
  for (const read of [detail, history]) {
    const states = read.enums.get(ref)?.choices.values;
    if (!states || states.length !== all.length || new Set(states).size !== all.length ||
        !states.every(value => typeof value === "string" && all.includes(value))) invalid();
  }
  for (const members of [fields, rows]) {
    if (!names.every(name => members.some(field => field.name === name && field.type === shared.contract.member_types.string))) invalid();
    if (members.find(field => field.name === policy.id)?.format !== shared.formats.names.uuid) invalid();
  }
  const completion = { state_path: path, pending_values: pendingValues, succeeded_values: succeededValues, failed_values: failedValues };
  return Object.freeze({ ...policy, status, collection, classify: (instance: unknown) => classifyOperationState(completion, instance) });
}

export type JobPolicy = Awaited<ReturnType<typeof loadJobPolicy>>;
