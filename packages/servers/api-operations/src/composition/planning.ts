import { listSchema } from "../planning/schema.js";
import { acceptedValues, enumChoices, executionConfig, executorSettings, isLoaded, readCorpusEnum, shared, type CorpusEnum, type EnumChoices, type JsonValue, type KinLayer, type OperationCatalog, type OperationFormResolver, type SensitiveInputBindings, type ValueSourceLayer } from "@spotultra/server-core";
import { parentReaders, type ParentReaders, type PlanningCorpus, type PlanningForm } from "../planning/index.js";
import { compilePlanningForm } from "./planning-form.js";
import { createResultIndex } from "./planning-results.js";

const executorNames = executionConfig.arguments;

export function createPlanningCorpus(catalog: OperationCatalog, formsSource: OperationFormResolver, layer: ValueSourceLayer, kin: KinLayer, lookupEnabled: (operation: string) => Promise<boolean>, bindings?: SensitiveInputBindings): PlanningCorpus {
  const forms = new Map<string, Promise<PlanningForm>>();
  const resultIndex = createResultIndex(catalog, layer);
  const enums = new Map<number, Promise<CorpusEnum | undefined>>();
  async function readForm(id: string): Promise<PlanningForm> {
    const entry = catalog.entry(id);
    const { resolved } = await formsSource.resolvedForm({ [executorNames.plane]: entry.provider, [executorNames.id]: entry.reference_id });
    const document = resolved?.document;
    const contract = resolved?.contract;
    if (contract !== undefined) resultIndex.register(id, contract);
    return compilePlanningForm(document, contract, bindings);
  }
  async function readEnum(ref: number): Promise<CorpusEnum | undefined> {
    const path = [shared.corpus.enum_directory, String(ref), shared.corpus.enum_document].join(shared.paths.separator);
    return readCorpusEnum(JSON.parse(await catalog.readText(path, executorSettings.limits.enum_max_bytes)), ref);
  }
  function enumDocument(ref: number): Promise<CorpusEnum | undefined> {
    if (!enums.has(ref)) enums.set(ref, readEnum(ref));
    return enums.get(ref)!;
  }
  let readerIndex: ParentReaders | undefined;
  function readers(source: { readonly operation: string; readonly records: string }) {
    readerIndex ??= parentReaders(catalog.list().map((entry) => ({ id: entry.id, path: entry.path, method: entry.method, effect: entry.effect, retired: entry.retired, deprecated: entry.deprecated })), (id) => layer.operation(id));
    return readerIndex.readers(source);
  }
  return Object.freeze({
    layer,
    kin,
    results: resultIndex.results,
    readers,
    lookupEnabled,
    operation(id: string) {
      const entry = catalog.list().find((candidate) => candidate.id === id);
      return entry === undefined ? undefined : {
        id: entry.id, plane: entry.provider, reference_id: entry.reference_id, path: entry.path, name: entry.operation, summary: entry.summary, effect: entry.effect, contract_sha256: entry.contract_sha256,
        ...(entry.retired === undefined ? {} : { retired: entry.retired.message }),
        ...(entry.deprecated === undefined ? {} : { deprecated: entry.deprecated.message }),
      };
    },
    valueSource: (id: string) => {
      const loaded = layer.operation(id);
      return !isLoaded(loaded) ? loaded : { ...loaded, document: { ...loaded.document, ...(loaded.document.lists === undefined ? {} : { lists: loaded.document.lists.map((list) => listSchema(id, list)) }) } };
    },
    async enumValues(ref: number): Promise<readonly JsonValue[]> {
      const document = await enumDocument(ref);
      return document === undefined ? [] : acceptedValues(document);
    },
    async enumChoices(ref: number): Promise<EnumChoices> {
      const document = await enumDocument(ref);
      return document === undefined ? { values: [] } : enumChoices(document);
    },
    form(id: string) {
      if (!forms.has(id)) forms.set(id, readForm(id));
      return forms.get(id)!;
    },
  });
}
