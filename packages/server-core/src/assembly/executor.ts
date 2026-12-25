import { contractsConfig } from "../contracts/config.js";
import { runParameters } from "../contracts/index.js";
import { retiredError } from "../catalog/retired.js";
import type { CatalogEntry, OperationCatalog } from "../catalog/index.js";
import { resolveRequestSlots } from "../requests/index.js";
import { createOperationExecutor as assembleExecutor, createOperationResolver, executorSettings } from "../execution/index.js";
import type { OperationCredentialSource, OperationExecutor, OperationExecutorInput, OperationFormResolver, OperationFileReader, OperationSpool } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { conditionalEncodings, isLoaded, misplacedRefusal, refusedValues, requestMember, serviceRefusalValues } from "../sources/index.js";
import { createDownloadWriter } from "../storage/downloads.js";
import { createFileReader } from "../storage/local.js";
import { createUncertainWrites } from "../storage/uncertain-writes.js";
import { createSavedResultStore } from "../storage/results.js";
import type { StoredTicket } from "../execution/state.js";
import type { OperationCorpus } from "./corpus.js";

interface CorpusExecutorInput {
  readonly corpus: OperationCorpus;
  readonly downloads_root: string;
  readonly uncertain_root?: string;
  readonly files_root?: string;
  readonly files?: OperationFileReader;
  readonly spool?: OperationSpool;
  readonly credentials: OperationCredentialSource;
  readonly bindings?: NonNullable<OperationExecutorInput["bindings"]>;
  readonly lifecycle?: OperationExecutorInput["lifecycle"];
  readonly fetch?: typeof fetch;
  readonly sleep?: OperationExecutorInput["sleep"];
}

export function createOperationExecutor(input: OperationExecutorInput, uncertainRoot?: string): OperationExecutor & OperationFormResolver {
  return assembleExecutor(input, requestMember, createSavedResultStore<StoredTicket>(input.limits, input.now), createUncertainWrites(uncertainRoot));
}

function corpusSettings(catalog: OperationCatalog): Pick<OperationExecutorInput, "providers" | "limits" | "catalog" | "contract" | "longRunning" | "lifecycle"> {
  return {
    ...executorSettings,
    ...(catalog.longRunning ? {
      longRunning: catalog.longRunning,
      contract: { ...executorSettings.contract, lifecyclePlanes: { [contractsConfig.grammar.lifecycle_kinds.fabric_core_lro]: [catalog.longRunning.status.plane] } },
    } : {}),
    catalog: {
      async resolve(provider, id) {
        const entry = catalog.entry([provider, id].join(shared.paths.separator));
        if (entry.retired !== undefined) throw retiredError(entry.id, entry.retired);
        return entry;
      },
      readText: catalog.readText,
    },
  };
}

export async function corpusRequestInputs(catalog: OperationCatalog, entry: CatalogEntry) {
  const resolver = createOperationResolver(corpusSettings(catalog));
  const operation = await resolver.load(entry.provider, entry.reference_id);
  const slots = resolveRequestSlots(operation.contract, operation.enums, operation.contract.sourceDocument, entry.fixed_query);
  const wrappers = (operation.contract.requiredWrappers ?? [])
    .filter(wrapper => wrapper.when === contractsConfig.grammar.required_wrapper_when.always)
    .map(wrapper => shared.addresses.locations.body + shared.addresses.location_separator + wrapper.path);
  return { slots, wrappers, contract: operation.contract, enums: operation.enums };
}

export function createCorpusExecutor(input: CorpusExecutorInput): OperationExecutor & OperationFormResolver {
  const { catalog, sources } = input.corpus;
  return createOperationExecutor({
    ...corpusSettings(catalog),
    diagnostics: input.corpus.diagnostics,
    ...(input.lifecycle === undefined ? {} : { lifecycle: input.lifecycle }),
    credentials: input.credentials,
    downloads: createDownloadWriter(input.downloads_root),
    files: input.files ?? createFileReader(input.files_root),
    ...(input.spool === undefined ? {} : { spool: input.spool }),
    encodings: (id) => conditionalEncodings(sources, id),
    refusalValues: (id) => serviceRefusalValues(sources, id),
    refusals: (id, values) => {
      const loaded = sources.operation(id);
      return isLoaded(loaded) ? refusedValues(loaded.document, values) : undefined;
    },
    misplaced: (id, contract, values) => {
      const loaded = sources.operation(id);
      return misplacedRefusal(values, isLoaded(loaded) ? loaded.document.members : [], runParameters(contract.sourceDocument));
    },
    ...(input.bindings === undefined ? {} : { bindings: input.bindings }),
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    ...(input.sleep === undefined ? {} : { sleep: input.sleep }),
  }, input.uncertain_root);
}
