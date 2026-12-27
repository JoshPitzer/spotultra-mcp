import { KEYS, catalogConfig, isLoaded, type ChildList, type IdentitySource, type JsonValue, type ListCondition, type ListEntry, type LoadedValueSource } from "@spotultra/server-core";
import { definitionCases } from "./codes.js";
import { scopeDisagreement } from "./scopes.js";
import { PlanRefusal, type PlannedDefinition, type PlannedOperation, type PlanningCorpus, type PlanningForm, type PlanningOperation, type WrittenList } from "./types.js";

export class PlanCatalog {
  private readonly _operations = new Map<string, PlannedOperation>();

  get operations(): ReadonlyMap<string, PlannedOperation> { return this._operations; }

  constructor(private readonly corpus: Pick<PlanningCorpus, "enumValues" | "form" | "itemDefinition" | "operation" | "valueSource">) {}

  async loaded(id: string, named = false): Promise<{ operation: PlanningOperation; loaded: LoadedValueSource; form: PlanningForm } | string> {
    const operation = this.corpus.operation(id);
    const entry = this.corpus.valueSource(id);
    if (operation === undefined) return id;
    if (operation.retired !== undefined) throw new PlanRefusal(catalogConfig.retired.code, operation.retired, { operation: id });
    if (operation.deprecated !== undefined && !named) return operation.deprecated;
    if (!isLoaded(entry)) return entry?.problem ?? id;
    const form = await this.corpus.form(id);
    const disagreement = scopeDisagreement(entry.document[KEYS.choices] ?? [], form);
    if (disagreement !== undefined) return disagreement;
    this._operations.set(id, { id, contract_sha256: operation.contract_sha256, value_source_sha256: entry.sha256, ...(operation.lifecycle_sha256 ? { lifecycle_sha256: operation.lifecycle_sha256 } : {}) });
    return { operation, loaded: entry, form };
  }

  listOf(source: IdentitySource): ListEntry | undefined {
    const entry = this.corpus.valueSource(source[KEYS.operation]);
    const list = isLoaded(entry) ? entry.document[KEYS.lists]?.find((list) => list[KEYS.records] === source[KEYS.records]) : undefined;
    return list === undefined ? undefined : list;
  }

  childList(child: ChildList): ListEntry | undefined {
    const entry = this.corpus.valueSource(child[KEYS.operation]);
    const list = isLoaded(entry) ? entry.document[KEYS.lists]?.find((list) => list[KEYS.records] === child[KEYS.records]) : undefined;
    return list === undefined ? undefined : list;
  }

  definitions(lists: readonly WrittenList[]): Promise<readonly PlannedDefinition[]> {
    const named = lists.filter((list) => list.definition !== undefined);
    return Promise.all([...new Set(named.map((list) => list.definition!))].map(async (id) => ({
      id, input: named.find((list) => list.definition === id)!.carried_in!, definition: await this.corpus.itemDefinition(id), cases: [...new Set(named.filter((list) => list.definition === id).map((list) => list.replaces === true ? definitionCases.update : definitionCases.create))],
    })));
  }

  offerable(condition: ListCondition): boolean {
    const child = condition[KEYS.child];
    return child === undefined || this.childList(child) !== undefined;
  }

  async allowedValues(source: { readonly enum_ref?: number; readonly values?: readonly JsonValue[] }): Promise<readonly JsonValue[]> {
    const values = source[KEYS.values];
    if (values !== undefined) return values;
    const enumRef = source[KEYS.enum_ref];
    if (enumRef !== undefined) return this.corpus.enumValues(enumRef);
    return [];
  }
}
