import { contractsConfig, digestHex, sameJson, shared, type LoadedOperationContract, type OperationCorpus } from "@spotultra/server-core";
import settings from "../../config/tools/queries.json" with { type: "json" };
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import type { ConfiguredOperation } from "./table.js";
import { exact, word } from "./validation.js";

const types = shared.contract.member_types;
const bodyPrefix = shared.addresses.locations.body + shared.addresses.location_separator;
type ResponseFields = NonNullable<LoadedOperationContract["responseVariants"][number]["root"]>["members"];

function invalid(): never {
  refuse(errors.query_policy_invalid);
}

function collection(members: ResponseFields, itemType: string) {
  const arrays = members?.filter(member => member.type === types.array);
  const field = arrays?.[0];
  if (!field || arrays?.length !== 1 || !word(field.name) || field.items?.type !== itemType) invalid();
  return field;
}

function fields(checked: CheckedOperations, binding: ConfiguredOperation) {
  const contract = checked.resolved.get(binding.id)?.contract;
  if (!contract || contract.method !== shared.http.methods.post || contract.effect !== contractsConfig.grammar.read_effect ||
      contract.responseVariants.length !== 1) invalid();
  const input = (slot: string | undefined) => contract.body?.members?.find(m => bodyPrefix + m.name === slot);
  const queries = input(binding.slots.queries);
  const members = queries?.items?.members;
  const query = members?.[0];
  if (queries?.type !== types.array || !queries.required || queries.items?.type !== types.object || members?.length !== 1 ||
      !query?.required || !word(query.name) || query.type !== types.string || input(binding.slots.include_nulls)?.type !== types.boolean) invalid();
  const results = collection(contract.responseVariants[0]?.root?.members, types.object);
  const children = results.items?.members;
  const tables = collection(children, types.object);
  const rows = collection(tables.items?.members, types.dynamic_scalar_record);
  const prefixes = new Set(children?.filter(m => m.type === types.string && m.name.includes(shared.addresses.member_separator))
    .map(m => m.name.split(shared.addresses.member_separator)[0]));
  const [error] = prefixes;
  if (prefixes.size !== 1 || !word(error) || error === tables.name) invalid();
  return Object.freeze({ query: query.name, results: results.name, tables: tables.name, rows: rows.name, error });
}

export async function loadQueryPolicy(corpus: OperationCorpus, checked: CheckedOperations) {
  let raw: unknown;
  try { raw = JSON.parse(await corpus.catalog.readText(shared.corpus.cli_queries, shared.limits.contract_max_bytes)); }
  catch { invalid(); }
  if (!exact(raw, settings.root) || typeof raw.include_nulls !== "boolean" || !exact(raw.shape, Object.keys(settings.approved_shapes))) invalid();
  const shape: Record<string, string> = {};
  for (const [name, approved] of Object.entries(settings.approved_shapes)) {
    const query = raw.shape[name];
    if (typeof query !== "string" || digestHex(query) !== approved) invalid();
    shape[name] = query;
  }
  const { workspace, personal } = checked.operations.execute_queries;
  if (!workspace || !personal || workspace.id === personal.id) invalid();
  const request = fields(checked, workspace);
  if (!sameJson(request, fields(checked, personal))) invalid();
  return Object.freeze({ ...request, include_nulls: raw.include_nulls, shape: Object.freeze(shape) });
}

export type QueryPolicy = Awaited<ReturnType<typeof loadQueryPolicy>>;
