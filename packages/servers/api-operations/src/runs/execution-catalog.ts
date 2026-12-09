import type { CatalogCapability } from "./state.js";
import { planStep } from "./run-facts.js";
import { KEYS, isIdentitySource, isLoaded, type ListEntry } from "@spotultra/server-core";
import type { PlanInput, PlanningForm } from "../planning/execution-contract.js";
import type { RunnerDependencies } from "./runner-types.js";

export class RunCatalog {
  private readonly forms = new Map<string, PlanningForm>();

  constructor(private readonly deps: Pick<RunnerDependencies, "corpus">, private readonly run: CatalogCapability) {}

  async prepareForms(): Promise<void> {
    for (const step of this.run.plan.steps) if (!this.forms.has(step.operation)) this.forms.set(step.operation, await this.deps.corpus.form(step.operation));
  }

  preparedForm(operation: string): PlanningForm | undefined {
    return this.forms.get(operation);
  }

  async form(operation: string): Promise<PlanningForm> {
    return this.forms.get(operation) ?? await this.deps.corpus.form(operation);
  }

  async slots(operation: string): Promise<ReadonlySet<string>> {
    return (await this.form(operation)).slot_keys;
  }

  memberDocument(input: PlanInput) {
    const operation = planStep(this.run, input.step)?.operation;
    const loaded = operation === undefined ? undefined : this.deps.corpus.valueSource(operation);
    return isLoaded(loaded) ? loaded.document[KEYS.members].find((member) => member[KEYS.member] === input.member) : undefined;
  }

  sourceOperation(input: PlanInput): string {
    const source = this.memberDocument(input)?.[KEYS.source];
    return isIdentitySource(source) ? source[KEYS.operation] : "";
  }

  listEntry(operation: string, records: string): ListEntry | undefined {
    const loaded = this.deps.corpus.valueSource(operation);
    return isLoaded(loaded) ? (loaded.document[KEYS.lists] ?? []).find((list) => list[KEYS.records] === records) : undefined;
  }

  ownList(operation: string): ListEntry | undefined {
    const loaded = this.deps.corpus.valueSource(operation);
    const lists = isLoaded(loaded) ? loaded.document[KEYS.lists] ?? [] : [];
    return lists.length === 1 ? lists[0] : undefined;
  }
}
