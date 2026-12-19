import { addressParts, contractsConfig, corpusRequestInputs, lifecycleConfig, pattern, sameJson, shared, type LoadedOperationContract, type OperationCorpus } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";

const placeholder = pattern(lifecycleConfig.patterns.path_template_variable);
const accepted = contractsConfig.bounds.accepted_status;
const kinds = contractsConfig.grammar.lifecycle_kinds;
const pathPrefix = shared.addresses.locations.path + shared.addresses.location_separator;

function invalid(): never {
  refuse(errors.refresh_policy_invalid);
}

async function detailFor({ catalog }: OperationCorpus, id: string) {
  try {
    const entry = catalog.entry(id);
    if (entry.id !== id || entry.retired || Object.keys(entry.fixed_query).length) invalid();
    return await corpusRequestInputs(catalog, entry);
  } catch { invalid(); }
}

export async function checkRefreshDetail(corpus: OperationCorpus, provider: string, start: LoadedOperationContract, historyStates: readonly string[]) {
  const recovery = start.recovery;
  if (!recovery || recovery.status !== accepted || recovery.read.plane !== start.plane) invalid();
  const { read, slot } = recovery;
  const { contract, enums } = await detailFor(corpus, provider + shared.paths.separator + read.spotultraId);
  const slash = contract.path.lastIndexOf(shared.paths.separator);
  const handle = placeholder.exec(contract.path.slice(slash + 1))?.[1];
  const parameters = contract.pathParameters?.members;
  if (contract.sourceDocument.refresh !== undefined || contract.plane !== read.plane || contract.spotultraId !== read.spotultraId || contract.host !== start.host ||
      contract.method !== shared.http.methods.get || contract.path.slice(0, slash) !== start.path || !handle || pathPrefix + handle !== slot ||
      contract.body || contract.queryParameters || contract.headerParameters || !parameters || parameters.length !== read.bindings.length ||
      !parameters.every(member => member.required && member.type === shared.contract.member_types.string &&
        read.bindings.some(binding => binding.to === pathPrefix + member.name)) ||
      parameters.find(member => member.name === handle)?.format !== shared.formats.names.uuid) invalid();

  const follow = contract.responseVariants.find(variant => variant.status === accepted)?.lifecycle;
  if (!follow || follow.kind !== kinds.accepted_with_reconciliation_read || !("read" in follow) || follow.reads) invalid();
  const self = follow.read;
  if (self.plane !== contract.plane || self.spotultraId !== contract.spotultraId || self.target || self.initial || self.match || self.result ||
      self.bindings.length !== parameters.length || !parameters.every(member =>
        self.bindings.some(binding => binding.from === pathPrefix + member.name && binding.to === binding.from)) ||
      !sameJson(self.completion, read.completion)) invalid();

  const { section, path } = addressParts(read.completion.path);
  const { pendingValues, succeededValues, failedValues } = read.completion;
  const states = [...pendingValues, ...succeededValues, ...failedValues, ...historyStates];
  if (section !== shared.addresses.locations.response || !contract.responseVariants.some(variant => variant.lifecycle.kind === kinds.terminal)) invalid();
  for (const variant of contract.responseVariants) {
    const member = variant.root?.members?.find(field => field.name === path);
    if (member?.type !== shared.contract.member_types.string || member.enum_ref === undefined) invalid();
    const choices = enums.get(member.enum_ref)?.choices.values;
    if (!choices || !states.every(state => choices.includes(state))) invalid();
  }
}
