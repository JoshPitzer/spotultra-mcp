import { addressParts, classifyOperationState, contractsConfig, isLoaded, isObject, pattern, requestMember, shared, type OperationCorpus } from "@spotultra/server-core";
import { sharedConfig } from "../shared/config.js";
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import { operationsConfig } from "./config.js";

type JobType = { readonly job_type: string; readonly parameter_type: string | null };

const schema = operationsConfig.jobSchema;
const identifier = pattern(schema.identifier);
const utc = pattern(schema.utc);
const zoned = pattern(schema.zone);
const grammar = contractsConfig.grammar;

function invalid(): never {
  refuse(errors.job_policy_invalid);
}

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function word(value: unknown): value is string {
  return typeof value === "string" && identifier.test(value) && !shared.addresses.reserved_member_names.includes(value);
}

function parse(doc: unknown, supported: readonly string[], allowed: readonly unknown[]) {
  if (!exact(doc, schema.root) || doc.document !== schema.document || !supported.length) invalid();
  const { job_types, execution, instance } = doc;
  if (!exact(job_types, supported) || !exact(execution, schema.execution) || !exact(instance, schema.instance)) invalid();
  const types: Record<string, JobType> = {};
  for (const item of supported) {
    const spec = job_types[item];
    if (!exact(spec, schema.job_type)) invalid();
    const { job_type, parameter_type } = spec;
    if (!word(job_type) || !allowed.includes(job_type) || !(parameter_type === null || word(parameter_type))) invalid();
    types[item] = Object.freeze({ job_type, parameter_type });
  }
  if (new Set(Object.values(types).map(item => item.job_type)).size !== supported.length) invalid();
  const { parameters, value, type } = execution;
  if (!word(parameters) || !word(value) || !word(type) || value === type) invalid();
  const { id, start, failure_message, unqualified_start_suffix: suffix } = instance;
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
  const { operations, resolved } = checked;
  const binding = operations.run_job.workspace;
  const run = resolved.get(binding.id);
  const detail = resolved.get(operations.job_instance.workspace.id);
  const history = resolved.get(operations.job_instances.workspace.id);
  const layer = corpus.sources.operation(binding.id);
  if (!run || !detail || !history || !isLoaded(layer)) invalid();
  const source = layer.document.members.find(member => member.member === requestMember(binding.slots.job_type!))?.source;
  if (!source || !("values" in source) || !Array.isArray(source.values) ||
      !run.slots.some(slot => slot.key === binding.slots.execution && slot.descriptor.type === shared.contract.member_types.object)) invalid();
  let raw: unknown;
  try { raw = JSON.parse(await corpus.catalog.readText(shared.corpus.job_execution, shared.limits.contract_max_bytes)); }
  catch { invalid(); }
  const policy = parse(raw, supported, source.values);
  const reads = run.contract.responseVariants.flatMap(({ lifecycle }) =>
    lifecycle.kind === grammar.lifecycle_kinds.accepted_with_reconciliation_read && "reads" in lifecycle ? lifecycle.reads ?? [] : []);
  const polls = reads.filter(r => r.disposition === grammar.dispositions.poll);
  const poll = polls[0];
  if (polls.length !== 1 || !poll?.completion || poll.spotultraId !== detail.contract.spotultraId || poll.plane !== detail.contract.plane ||
      !reads.some(r => r.spotultraId === history.contract.spotultraId && r.plane === history.contract.plane && r.disposition === grammar.dispositions.accepted_untrackable)) invalid();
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
  const states = detail.enums.get(ref)?.choices.values;
  if (!states || states.length !== all.length || !states.every(value => typeof value === "string" && all.includes(value))) invalid();
  for (const members of [fields, rows]) {
    if (!names.every(name => members.some(field => field.name === name && field.type === shared.contract.member_types.string))) invalid();
    if (members.find(field => field.name === policy.id)?.format !== shared.formats.names.uuid) invalid();
  }
  const completion = { state_path: path, pending_values: pendingValues, succeeded_values: succeededValues, failed_values: failedValues };
  return Object.freeze({ ...policy, status, collection, classify: (instance: unknown) => classifyOperationState(completion, instance) });
}

export type JobPolicy = Awaited<ReturnType<typeof loadJobPolicy>>;
