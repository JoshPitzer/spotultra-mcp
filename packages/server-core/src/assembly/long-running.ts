import type { OperationCatalog } from "../catalog/index.js";
import { contractsConfig } from "../contracts/config.js";
import { loadOperationContractJson } from "../contracts/index.js";
import { executorSettings } from "../execution/index.js";
import { lifecycleConfig } from "../lifecycle/config.js";
import type { LongRunningPolicy, TrackingRead } from "../lifecycle/index.js";
import { acceptedValues, readCorpusEnum } from "../requests/index.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { ApiOperationsError } from "../shared/errors.js";
import { isObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";

const kinds = contractsConfig.grammar.lifecycle_kinds;
const layout = lifecycleConfig.policy;
const headerName = pattern(contractsConfig.patterns.control_header_name);
const placeholder = pattern(lifecycleConfig.patterns.path_template_variable);

function invalid(): never {
  throw new ApiOperationsError(lifecycleConfig.errors.invalid_lro_policy, layout.invalid);
}

function states(raw: unknown): readonly string[] {
  if (!Array.isArray(raw) || !raw.length || !raw.every(value => typeof value === "string" && value.trim())) invalid();
  return Object.freeze(raw);
}

async function trackingRead(catalog: OperationCatalog, id: unknown) {
  if (typeof id !== "string") invalid();
  const entry = catalog.entry(id);
  if (entry.retired || entry.long_running || entry.method !== shared.http.methods.get || Object.keys(entry.fixed_query).length) invalid();
  const text = await catalog.readText(entry.contract_path, shared.limits.contract_max_bytes);
  if (digestHex(text) !== entry.contract_sha256) invalid();
  const contract = loadOperationContractJson(text, executorSettings.contract);
  const { plane, spotultraId, host, path, operation: name, responseVariants } = contract;
  const provider = Object.values(executorSettings.providers).find(candidate => candidate.plane === plane);
  if (!provider || !provider.origins.includes(shared.http.origin_prefix + host)) invalid();
  const parameters = contract.pathParameters?.members;
  const parameter = parameters?.[0];
  const variables = path.split(shared.paths.separator).filter(part => placeholder.test(part));
  if (plane !== entry.plane || spotultraId !== entry.reference_id || contract.body || contract.queryParameters || contract.headerParameters ||
      parameters?.length !== 1 || !parameter?.required || parameter.format !== shared.formats.names.uuid ||
      variables.length !== 1 || placeholder.exec(variables[0]!)?.[1] !== parameter.name ||
      [...path.matchAll(pattern(shared.patterns.path_placeholder))].length !== 1 ||
      !responseVariants.every(v => v.lifecycle.kind === kinds.terminal)) invalid();
  const target: TrackingRead = Object.freeze({ id, plane, spotultraId, host, path, name, parameter: parameter.name });
  return { target, placeholder: variables[0]!, variants: responseVariants, digest: entry.contract_sha256 };
}

async function load(catalog: OperationCatalog): Promise<LongRunningPolicy> {
  const text = await catalog.readText(shared.corpus.lifecycle_policies, shared.limits.contract_max_bytes);
  const document: unknown = JSON.parse(text);
  if (!isObject(document) || document.document !== layout.document || Object.keys(document).some(key => key !== contractsConfig.keys.document && key !== kinds.fabric_core_lro)) invalid();
  const raw = document[kinds.fabric_core_lro];
  if (!isObject(raw) || Object.keys(raw).length !== layout.keys.length || !layout.keys.every(key => Object.hasOwn(raw, key))) invalid();
  const status = await trackingRead(catalog, raw.status_operation);
  const result = await trackingRead(catalog, raw.result_operation);
  if (status.target.plane !== result.target.plane || status.target.host !== result.target.host ||
      status.target.path === result.target.path || status.placeholder !== result.placeholder) invalid();
  const { operation_id_header, state_path, transient_result_statuses, result_status_aliases } = raw;
  if (typeof operation_id_header !== "string" || !headerName.test(operation_id_header) ||
      operation_id_header.length > executorSettings.contract.limits.maxHeaderNameBytes || typeof state_path !== "string") invalid();
  const pending_values = states(raw.pending_values);
  const succeeded_values = states(raw.succeeded_values);
  const failed_values = states(raw.failed_values);
  const all = [...pending_values, ...succeeded_values, ...failed_values];
  const declared = new Set(all);
  if (declared.size !== all.length) invalid();
  for (const variant of status.variants) {
    const member = variant.root?.members?.find(m => m.name === state_path);
    if (!member?.alwaysPresent || member.type !== shared.contract.member_types.string || member.enum_ref === undefined) invalid();
    const file = [shared.corpus.enum_directory, String(member.enum_ref), shared.corpus.enum_document].join(shared.paths.separator);
    const definition = readCorpusEnum(JSON.parse(await catalog.readText(file, executorSettings.limits.enum_max_bytes)), member.enum_ref);
    if (!definition || definition.type !== member.type) invalid();
    const values = acceptedValues(definition);
    if (values.length !== all.length || !values.every(v => typeof v === "string" && declared.has(v))) invalid();
  }
  const actual = result.variants.map(v => v.status);
  const success = shared.http.success_status;
  if (!isObject(result_status_aliases)) invalid();
  const aliases: Record<string, number> = {};
  for (const [source, target] of Object.entries(result_status_aliases)) {
    if (!actual.some(code => String(code) === source) || typeof target !== "number" || !Number.isInteger(target) ||
        target < success.minimum || target > success.maximum || target === Number(source)) invalid();
    aliases[source] = target;
  }
  const mapped = Object.values(aliases);
  for (const entry of catalog.list()) {
    if (!entry.long_running || entry.retired) continue;
    if (entry.plane !== status.target.plane || entry.host !== status.target.host) invalid();
    const schema = entry.long_running.result_status;
    if (schema !== undefined && !actual.includes(schema) && !mapped.includes(schema)) invalid();
  }
  if (!Array.isArray(transient_result_statuses) || new Set(transient_result_statuses).size !== transient_result_statuses.length ||
      !transient_result_statuses.every((code): code is number => typeof code === "number" && Number.isInteger(code) &&
        code >= success.minimum && code <= shared.http.error_status.maximum && !actual.includes(code) && !mapped.includes(code))) invalid();
  return Object.freeze({
    sha256: digestHex(JSON.stringify([text, status.digest, result.digest])),
    status: status.target, result: result.target, operation_id_placeholder: status.placeholder, operation_id_header, state_path,
    pending_values, succeeded_values, failed_values, status_http_statuses: Object.freeze(status.variants.map(v => v.status)),
    transient_result_statuses: Object.freeze(transient_result_statuses), result_status_aliases: Object.freeze(aliases),
  });
}

export async function loadLongRunningPolicy(catalog: OperationCatalog): Promise<LongRunningPolicy> {
  try { return await load(catalog); }
  catch { return invalid(); }
}
