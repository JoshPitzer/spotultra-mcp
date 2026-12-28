import { acceptedValues, isObject, requestAddress, enumChoices, executionConfig, executorSettings, readCorpusEnum, readItemDefinition, shared, type CorpusEnum, type EnumChoices, type ItemDefinition, type ItemDefinitionFailure, type JsonValue, type KinLayer, type OperationCatalog, type OperationFormResolver, type OperationInvoker, type SensitiveInputBindings, type ValueSourceLayer } from "@spotultra/server-core";
import { parentReaders, type ParentReaders, type PlanningCorpus, type PlanningForm, type RehearsalEntry, type RehearsalRefusal } from "../planning/index.js";
import { compilePlanningForm } from "./planning-form.js";
import { planningConfig } from "../planning/config.js";
import { executionViolationsSay } from "../runs/execution-failures.js";
import { assemble, ownViolations, splitFiles, violationMember } from "../runs/values.js";
import { createResultIndex } from "./planning-results.js";

const executorNames = executionConfig.arguments;

export function createPlanningCorpus(catalog: OperationCatalog, formsSource: OperationFormResolver, layer: ValueSourceLayer, kin: KinLayer, lookupEnabled: (operation: string) => Promise<boolean>, bindings?: SensitiveInputBindings, invoker?: Pick<OperationInvoker, "compose" | "release">): PlanningCorpus {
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
  const definitions = new Map<number, Promise<ItemDefinition | ItemDefinitionFailure>>();
  function itemDefinition(ref: number): Promise<ItemDefinition | ItemDefinitionFailure> {
    if (!definitions.has(ref)) definitions.set(ref, readItemDefinition(catalog.readText, ref));
    return definitions.get(ref)!;
  }
  let readerIndex: ParentReaders | undefined;
  function readers(source: { readonly operation: string; readonly records: string }) {
    readerIndex ??= parentReaders(catalog.list().map((entry) => ({ id: entry.id, path: entry.path, method: entry.method, effect: entry.effect, retired: entry.retired, deprecated: entry.deprecated })), (id) => layer.operation(id));
    return readerIndex.readers(source);
  }
  function form(id: string): Promise<PlanningForm> {
    if (!forms.has(id)) forms.set(id, readForm(id));
    return forms.get(id)!;
  }
  async function rehearse(id: string, entries: readonly RehearsalEntry[], substituted: readonly string[], placed: readonly string[]): Promise<RehearsalRefusal | undefined> {
    if (invoker === undefined) return undefined;
    const entry = catalog.entry(id);
    const slots = (await form(id)).slot_keys;
    const attempt = await invoker.compose({ plane: entry.provider, id: entry.reference_id, ...splitFiles(assemble(entries, slots), executionConfig.files) });
    if (!("error" in attempt)) { invoker.release(attempt.composed); return undefined; }
    const violations = Array.isArray(attempt.error.violations) ? attempt.error.violations.filter(isObject) : [];
    const own = ownViolations(violations, substituted, slots, placed);
    if (violations.length > 0 ? own.length === 0 : [...substituted, ...placed].some((member) => requestAddress(member)?.section === planningConfig.refs.body_section)) return undefined;
    const [refused] = Array.isArray(attempt.error.refusals) ? attempt.error.refusals.filter(isObject) : [];
    const member = own[0] === undefined ? refused?.member : violationMember(own[0]);
    return { says: executionViolationsSay({ ...attempt.error, violations: own }), ...(typeof member === "string" ? { member } : {}) };
  }
  return Object.freeze({
    rehearse,
    layer,
    kin,
    results: resultIndex.results,
    readers,
    lookupEnabled,
    operation(id: string) {
      const entry = catalog.list().find((candidate) => candidate.id === id);
      return entry === undefined ? undefined : {
        id: entry.id, plane: entry.provider, reference_id: entry.reference_id, path: entry.path, name: entry.operation, effect: entry.effect, contract_sha256: entry.contract_sha256,
        ...(entry.long_running && catalog.longRunning ? { lifecycle_sha256: catalog.longRunning.sha256 } : {}),
        ...(entry.retired === undefined ? {} : { retired: entry.retired.message }),
        ...(entry.deprecated === undefined ? {} : { deprecated: entry.deprecated.message }),
        ...(entry.note === undefined ? {} : { note: entry.note }),
      };
    },
    valueSource: (id: string) => layer.operation(id),
    async enumValues(ref: number): Promise<readonly JsonValue[]> {
      const document = await enumDocument(ref);
      return document === undefined ? [] : acceptedValues(document);
    },
    async enumChoices(ref: number): Promise<EnumChoices> {
      const document = await enumDocument(ref);
      return document === undefined ? { values: [] } : enumChoices(document);
    },
    itemDefinition,
    form,
  });
}
