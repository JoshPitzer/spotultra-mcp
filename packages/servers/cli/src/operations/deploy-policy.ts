import { contractsConfig, corpusRequestInputs, isObject, shared, type OperationCorpus } from "@spotultra/server-core";
import { exchange, sharedConfig } from "../shared/config.js";
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import { operationsConfig } from "./config.js";
import type { Columns, Operations } from "./table.js";
import { exact, word } from "./validation.js";

const schema = operationsConfig.deploySchema;
const types = shared.contract.member_types;
const terminal = contractsConfig.grammar.lifecycle_kinds.terminal;

interface Roles {
  readonly create: keyof Operations;
  readonly update?: keyof Operations;
  readonly format?: string;
}

function invalid(): never {
  refuse(errors.deploy_policy_invalid);
}

function role(corpus: OperationCorpus, checked: CheckedOperations, key: unknown, type: string, action: string) {
  if (!word(key) || !Object.hasOwn(checked.operations, key)) invalid();
  const name = key as keyof Operations;
  const columns = checked.operations[name];
  const binding = columns.workspace;
  const entry = corpus.catalog.entry(binding.id);
  const resolved = checked.resolved.get(binding.id);
  const area = entry.area.replaceAll(schema.area_separator, "").toLowerCase();
  const item = type.toLowerCase();
  if (!resolved || columns.personal || entry.retired || entry.action !== action ||
      (area !== item && area !== item + schema.plural) || entry.contract_sha256 !== checked.identities.get(binding.id)?.operation_sha256 ||
      resolved.contract.method !== shared.http.methods.post || resolved.contract.operation !== binding.name) invalid();
  const notebook = type === exchange.kinds.profiling_notebook;
  if (notebook !== (binding.slots.format !== undefined)) invalid();
  if (notebook) {
    const format = resolved.slots.find(slot => slot.key === binding.slots.format)?.descriptor;
    if (format?.type !== types.string || format.permitted_values && !format.permitted_values.includes(exchange.notebook_format)) invalid();
  }
  const usesParts = binding.slots.parts !== undefined;
  if (usesParts === (type === exchange.kinds.profiling_lakehouse)) invalid();
  if (usesParts) {
    const parts = resolved.slots.find(slot => slot.key === binding.slots.parts)?.descriptor;
    const fields = parts?.items?.members;
    const part = exchange.definition_part;
    if (parts?.type !== types.array || parts.items?.type !== types.object || !fields ||
        ![part.path, part.payload, part.payload_type].every(field => fields.some(m => m.name === field && m.type === types.string && !m.credential_input)) ||
        !fields.find(m => m.name === part.payload_type)?.permitted_values?.includes(part.inline)) invalid();
  }
  return { name, resolved, usesParts };
}

export async function loadDeployPolicy(corpus: OperationCorpus, checked: CheckedOperations) {
  let doc: unknown;
  try { doc = JSON.parse(await corpus.catalog.readText(shared.corpus.cli_deployment, shared.limits.contract_max_bytes)); }
  catch { invalid(); }
  if (!exact(doc, schema.root) || !isObject(doc.kinds) || !word(doc.item_id) || !word(doc.item_type) ||
      doc.item_id !== exchange.members.report_id || doc.item_id === doc.item_type || typeof doc.failure_message !== "string") invalid();
  const supported = sharedConfig.tools.find(tool => tool.key === schema.tool)?.input_schema.properties.type?.enum ?? [];
  const mappings: Record<string, Roles> = {};
  for (const [kind, row] of Object.entries(doc.kinds)) {
    if (!Object.hasOwn(exchange.kinds, kind)) invalid();
    const type = exchange.kinds[kind as keyof typeof exchange.kinds];
    if (!supported.includes(type) || Object.hasOwn(mappings, type) || !isObject(row)) invalid();
    const create = role(corpus, checked, row.create, type, schema.actions.create);
    if (!exact(row, create.usesParts ? schema.both : schema.create)) invalid();
    const update = create.usesParts ? role(corpus, checked, row.update, type, schema.actions.update) : undefined;
    const source = create.resolved.contract;
    if (update && (update.resolved.contract.host !== source.host || update.resolved.contract.plane !== source.plane ||
        !update.resolved.contract.path.startsWith(source.path + shared.paths.separator))) invalid();
    const results = source.responseVariants.filter(v => v.lifecycle.kind === terminal);
    if (!results.length) invalid();
    for (const response of results) {
      const fields = response.root?.members;
      const identifier = fields?.find(m => m.name === doc.item_id);
      const ref = fields?.find(m => m.name === doc.item_type)?.enum_ref;
      if (identifier?.type !== types.string || identifier.format !== shared.formats.names.uuid ||
          ref === undefined || !create.resolved.enums.get(ref)?.choices.values.includes(type)) invalid();
    }
    mappings[type] = Object.freeze({ create: create.name, ...(update && { update: update.name }),
      ...(type === exchange.kinds.profiling_notebook && { format: exchange.notebook_format }) });
  }
  if (!supported.length || !exact(mappings, supported)) invalid();
  for (const binding of [checked.operations.read_report.workspace, checked.operations.read_report.personal]) {
    const report = binding && checked.resolved.get(binding.id);
    if (!report?.contract.responseVariants.some(v =>
      v.root?.members?.some(m => m.name === exchange.members.report_url && m.type === types.string) &&
      v.root.members.some(m => m.name === exchange.members.report_id && m.format === shared.formats.names.uuid))) invalid();
  }
  const status = corpus.catalog.longRunning?.status;
  if (!status) invalid();
  const state = checked.resolved.get(status.id) ?? await corpusRequestInputs(corpus.catalog, corpus.catalog.entry(status.id));
  const message = doc.failure_message.split(shared.addresses.member_separator);
  if (!message.every(word) || !state.contract.responseVariants.every(v => v.root?.members?.some(m => m.name === doc.failure_message && m.type === types.string))) invalid();
  return Object.freeze({ mappings: Object.freeze(mappings), itemId: doc.item_id, failureMessage: Object.freeze(message) });
}

export type DeployPolicy = Awaited<ReturnType<typeof loadDeployPolicy>>;

export function deployRoles(operations: Operations, type: string, policy: DeployPolicy): { create: Columns; update: Columns | undefined; format: string | undefined } | undefined {
  if (!Object.hasOwn(policy.mappings, type)) return undefined;
  const roles = policy.mappings[type]!;
  return { create: operations[roles.create], update: roles.update && operations[roles.update], format: roles.format };
}
