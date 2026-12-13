import { ApiOperationsError, KEYS, addressParts, executionConfig, executorSettings, interleave, isLoaded, requestMember, shared, sourcesConfig, type HandOver, type JobState, type LoadedOperationContract, type OperationCatalog, type ValueSourceLayer } from "@spotultra/server-core";
import { compositionConfig } from "./config.js";

type Result = { state_operation: string; result_operation: string; result_context: JobState["context"]; evidence: string };

export function createResultIndex(catalog: OperationCatalog, layer: ValueSourceLayer) {
  const declared = new Map<string, Result[]>();
  function declareResults(id: string, contract: LoadedOperationContract): void {
    const toSource = (address: string): string => {
      const { section, path } = addressParts(address);
      if (section === "") throw new ApiOperationsError(executionConfig.codes.contract_invalid, interleave(compositionConfig.results.unseparated, [address]));
      const rest = sourcesConfig.addresses.separator + path;
      if (section === compositionConfig.results.body_location) return sourcesConfig.addresses.response_section + rest;
      if (section === compositionConfig.results.header_location) return sourcesConfig.addresses.header_section + rest;
      return requestMember(address);
    };
    const reference = (plane: string, spotultraId: string): string => [Object.entries(executorSettings.providers).find(([, provider]) => provider.plane === plane)?.[0] ?? plane, spotultraId].join(shared.paths.separator);
    const found: Result[] = [];
    for (const variant of contract.responseVariants) {
      const lifecycle = variant.lifecycle;
      const read = "read" in lifecycle && lifecycle.reads === undefined ? lifecycle.read : undefined;
      const result = read?.result;
      if (read === undefined || result === undefined) continue;
      const context = result.bindings.flatMap((binding) => {
        const source = read.bindings.find((entry) => entry.to === binding.from);
        return source === undefined ? [] : [{ [KEYS.input]: toSource(binding.to), [KEYS.from_producer]: toSource(source.from) }];
      });
      found.push({ state_operation: reference(read.plane, read.spotultraId), result_operation: reference(result.plane, result.spotultraId), result_context: context as unknown as JobState["context"], evidence: compositionConfig.results.evidence });
    }
    if (found.length) declared.set(id, found);
  }
  let index: Map<string, Result[]> | undefined;
  function results(producer: string) {
    const own = declared.get(producer);
    if (own !== undefined) return own;
    if (index === undefined) {
      const built = new Map<string, Result[]>();
      const add = (operation: string, state: JobState | undefined): void => {
        const result = state?.[KEYS.result];
        if (state === undefined || result === undefined) return;
        const list = built.get(operation) ?? [];
        if (!list.some((entry) => entry.result_operation === result[KEYS.operation])) list.push({ state_operation: state[KEYS.operation], result_operation: result[KEYS.operation], result_context: result[KEYS.context], evidence: result[KEYS.evidence] });
        built.set(operation, list);
      };
      for (const entry of catalog.list()) {
        const loaded = layer.operation(entry.id);
        if (!isLoaded(loaded)) continue;
        for (const member of loaded.document[KEYS.members]) {
          const source = member[KEYS.source] as { readonly produced_by?: string; readonly state?: JobState; readonly handed_over_by?: readonly HandOver[] } | undefined;
          const producer = source?.[KEYS.produced_by];
          if (source !== undefined && producer !== undefined) add(producer, source[KEYS.state]);
          for (const handOver of source?.[KEYS.handed_over_by] ?? []) add(handOver[KEYS.operation], handOver[KEYS.state]);
        }
      }
      index = built;
    }
    return index.get(producer) ?? [];
  }
  return { register: declareResults, results };
}
