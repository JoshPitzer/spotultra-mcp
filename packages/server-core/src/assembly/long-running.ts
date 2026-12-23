import type { CatalogEntry, OperationCatalog } from "../catalog/index.js";
import { contractsConfig } from "../contracts/config.js";
import { loadOperationContractJson } from "../contracts/index.js";
import { executorSettings } from "../execution/index.js";
import { lifecycleConfig } from "../lifecycle/config.js";
import type { LongRunningPolicy, TrackingRead } from "../lifecycle/index.js";
import { acceptedValues, readCorpusEnum } from "../requests/index.js";
import { admitsOrigin } from "../execution/origins.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { ApiOperationsError } from "../shared/errors.js";
import { pattern } from "../shared/pattern.js";

const roles = contractsConfig.keys as { readonly [K in keyof typeof contractsConfig.keys]: K };
const layout = lifecycleConfig.policy;
const placeholder = pattern(lifecycleConfig.patterns.path_template_variable);

function invalid(): never {
  throw new ApiOperationsError(lifecycleConfig.errors.invalid_lro_policy, layout.invalid);
}

async function trackingRead(catalog: OperationCatalog, entry: CatalogEntry) {
  const { id } = entry;
  if (entry.retired || entry.long_running || entry.method !== shared.http.methods.get || Object.keys(entry.fixed_query).length) invalid();
  const text = await catalog.readText(entry.contract_path, shared.limits.contract_max_bytes);
  if (digestHex(text) !== entry.contract_sha256) invalid();
  const contract = loadOperationContractJson(text, executorSettings.contract);
  const { plane, spotultraId, host, path, operation: name, responseVariants, lifecycleTracking } = contract;
  const provider = Object.values(executorSettings.providers).find(candidate => candidate.plane === plane);
  if (!provider || !admitsOrigin(provider, shared.http.origin_prefix + host)) invalid();
  const parameters = contract.pathParameters?.members;
  const parameter = parameters?.[0];
  const variables = path.split(shared.paths.separator).filter(part => placeholder.test(part));
  if (!lifecycleTracking || plane !== entry.plane || spotultraId !== entry.reference_id || name !== entry.operation ||
      host !== entry.host || path !== entry.path || contract.body || contract.queryParameters || contract.headerParameters ||
      parameters?.length !== 1 || !parameter?.required || parameter.format !== shared.formats.names.uuid ||
      variables.length !== 1 || placeholder.exec(variables[0]!)?.[1] !== parameter.name ||
      [...path.matchAll(pattern(shared.patterns.path_placeholder))].length !== 1) invalid();
  const target: TrackingRead = Object.freeze({ id, plane, spotultraId, host, path, name, parameter: parameter.name });
  return { target, tracking: lifecycleTracking, placeholder: variables[0]!, variants: responseVariants, digest: entry.contract_sha256 };
}

async function load(catalog: OperationCatalog): Promise<LongRunningPolicy> {
  const [first, second, ...extra] = catalog.list().filter(entry => !entry.retired && entry.lifecycle_tracking);
  if (!first || !second || first.id === second.id || extra.length) invalid();
  const [left, right] = await Promise.all([trackingRead(catalog, first), trackingRead(catalog, second)]);
  const status = left.tracking.role === roles.status ? left : right;
  const result = left.tracking.role === roles.result ? left : right;
  if (status.tracking.role !== roles.status || result.tracking.role !== roles.result ||
      status.target.plane !== result.target.plane || status.target.host !== result.target.host ||
      status.target.path === result.target.path || status.placeholder !== result.placeholder) invalid();
  const { operation_id_header, state_path, pending_values, succeeded_values, failed_values } = status.tracking;
  const { transient_result_statuses, result_status_aliases } = result.tracking;
  const all = [...pending_values, ...succeeded_values, ...failed_values];
  const declared = new Set(all);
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
  const mapped = Object.values(result_status_aliases);
  for (const entry of catalog.list()) {
    if (!entry.long_running || entry.retired) continue;
    if (entry.plane !== status.target.plane || entry.host !== status.target.host) invalid();
    const schema = entry.long_running.result_status;
    if (schema !== undefined && !actual.includes(schema) && !mapped.includes(schema)) invalid();
  }
  return Object.freeze({
    sha256: digestHex(JSON.stringify([status.digest, result.digest])),
    status: status.target, result: result.target, operation_id_placeholder: status.placeholder, operation_id_header, state_path,
    pending_values, succeeded_values, failed_values, status_http_statuses: Object.freeze(status.variants.map(v => v.status)),
    transient_result_statuses, result_status_aliases: Object.freeze({ ...result_status_aliases }),
  });
}

export async function loadLongRunningPolicy(catalog: OperationCatalog): Promise<LongRunningPolicy> {
  try { return await load(catalog); }
  catch { return invalid(); }
}
