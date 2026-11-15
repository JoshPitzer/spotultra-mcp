import type { OperationCatalog } from "../catalog/index.js";
import { executorSettings } from "../execution/index.js";
import { parentReaders, type ParentReaders, type PlanningCorpus, type PlanningForm } from "../planning/index.js";
import type { OperationExecutor } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { isObject, type JsonValue } from "../shared/json.js";
import { isLoaded, type GapLayer, type HandOver, type JobState, type KinLayer, type ValueSourceLayer } from "../sources/index.js";

interface FormSlot {
  readonly key?: unknown;
  readonly server_owned?: unknown;
}

export function createPlanningCorpus(catalog: OperationCatalog, executor: OperationExecutor, layer: ValueSourceLayer, kin: KinLayer, gaps?: GapLayer): PlanningCorpus {
  const forms = new Map<string, Promise<PlanningForm>>();
  const enums = new Map<number, Promise<readonly JsonValue[]>>();
  async function readForm(id: string): Promise<PlanningForm> {
    const entry = catalog.entry(id);
    const reply = await executor.form({ plane: entry.provider, id: entry.reference_id });
    const document: unknown = JSON.parse(reply.text);
    const slots = isObject(document) && Array.isArray(document.slots) ? document.slots as readonly FormSlot[] : [];
    const keys = (owned: boolean) => new Set(slots.filter((slot) => typeof slot.key === "string" && (slot.server_owned === true) === owned).map((slot) => slot.key as string));
    return Object.freeze({ slot_keys: keys(false), server_keys: keys(true) });
  }
  async function readEnum(ref: number): Promise<readonly JsonValue[]> {
    const path = [shared.corpus.enum_directory, String(ref), shared.corpus.enum_document].join(shared.paths.separator);
    const document: unknown = JSON.parse(await catalog.readText(path, executorSettings.limits.enum_max_bytes));
    return isObject(document) && Array.isArray(document.values) ? Object.freeze([...document.values]) : [];
  }
  type Result = { state_operation: string; result_operation: string; result_context: JobState["context"]; evidence: string };
  let index: Map<string, Result[]> | undefined;
  function results(producer: string) {
    if (index === undefined) {
      const built = new Map<string, Result[]>();
      const add = (operation: string, state: JobState | undefined): void => {
        if (state?.result === undefined) return;
        const list = built.get(operation) ?? [];
        if (!list.some((entry) => entry.result_operation === state.result!.operation)) list.push({ state_operation: state.operation, result_operation: state.result.operation, result_context: state.result.context, evidence: state.result.evidence });
        built.set(operation, list);
      };
      for (const entry of catalog.list()) {
        const loaded = layer.operation(entry.id);
        if (!isLoaded(loaded)) continue;
        for (const member of loaded.document.members) {
          const source = member.source as { readonly produced_by?: string; readonly state?: JobState; readonly handed_over_by?: readonly HandOver[] } | undefined;
          if (source?.produced_by !== undefined) add(source.produced_by, source.state);
          for (const handOver of source?.handed_over_by ?? []) add(handOver.operation, handOver.state);
        }
      }
      index = built;
    }
    return index.get(producer) ?? [];
  }
  let readerIndex: ParentReaders | undefined;
  function readers(source: { readonly operation: string; readonly records: string }) {
    readerIndex ??= parentReaders(catalog.list().map((entry) => ({ id: entry.id, path: entry.path, method: entry.method, effect: entry.effect, retired: entry.retired })), (id) => layer.operation(id));
    return readerIndex.readers(source);
  }
  return Object.freeze({
    layer,
    kin,
    ...(gaps === undefined ? {} : { gaps }),
    results,
    readers,
    operation(id: string) {
      const entry = catalog.list().find((candidate) => candidate.id === id);
      return entry === undefined ? undefined : {
        id: entry.id, plane: entry.provider, reference_id: entry.reference_id, path: entry.path, name: entry.operation, summary: entry.summary, effect: entry.effect, contract_sha256: entry.contract_sha256,
        ...(entry.retired === undefined ? {} : { retired: entry.retired.message }),
      };
    },
    valueSource: (id: string) => layer.operation(id),
    enumValues(ref: number) {
      if (!enums.has(ref)) enums.set(ref, readEnum(ref));
      return enums.get(ref)!;
    },
    form(id: string) {
      if (!forms.has(id)) forms.set(id, readForm(id));
      return forms.get(id)!;
    },
  });
}
