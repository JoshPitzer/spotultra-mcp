import { KEYS, interleave, isIdentitySource, resolveSelect, returnedFields, type RuntimeSource, type ValueMember } from "@spotultra/server-core";
import { valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { acceptsList, listInRow, oneOf, suppliedInput, unindexed } from "./input-facts.js";
import { formInvalid } from "./request.js";
import { ref, type StepContext } from "./step-context.js";
import type { FileFill, FileUse, PlanningCorpus, ReturnedField } from "./types.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import type { RuntimeBindings } from "./bind-runtime.js";
import type { SourceSupply } from "./source-supply.js";
import type { PlanFeedback, PlanInputRegistry } from "./build-state.js";

const { errors, texts } = planningConfig;
const reasons = errors.reasons;

interface ReturnedBindingsContext {
  readonly corpus: Pick<PlanningCorpus, "form">;
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly graph: Pick<PlanGraph, "earlierGoals" | "steps">;
  readonly sets: Pick<PlanSets, "registerIdentity">;
  readonly answers: Pick<PlanAnswers, "given">;
  readonly feedback: Pick<PlanFeedback, "attempt">;
  readonly supply: Pick<SourceSupply, "handOver" | "returnedBy">;
  readonly runtime: Pick<RuntimeBindings, "handOver" | "returnedBy">;
}

function anyRecord({ step, member }: ReturnedField): ReturnedField {
  return { step, member: unindexed(member) };
}

export class ReturnedBindings {
  private readonly prepared = new Map<string, readonly (FileUse | undefined)[]>();

  constructor(private readonly ports: ReturnedBindingsContext) {}

  async prepare(context: StepContext): Promise<void> {
    for (const [key, answer] of Object.entries(this.ports.answers.given)) {
      const uses = answer.files ?? (answer.file === undefined ? [] : [answer.file]);
      if (!key.startsWith(ref(context.key, "")) || !uses.some((use) => use?.fill !== undefined)) continue;
      await this.ports.feedback.attempt(async () => {
        const files: (FileUse | undefined)[] = [];
        for (const use of uses) files.push(use && { path: use.path, ...(use.fill === undefined ? {} : { fill: await this.fills(context, key, use.fill) }) });
        this.prepared.set(key, files);
      });
    }
  }

  files(key: string): readonly (FileUse | undefined)[] | undefined {
    return this.prepared.get(key);
  }

  async bind(context: StepContext, member: ValueMember, required: boolean, given: ReturnedField): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const source = member[KEYS.source];
    const field = acceptsList(context, member) ? given : anyRecord(given);
    if (isIdentitySource(source)) this.ports.sets.registerIdentity(key, source);
    this.earlier(context, key, field);
    if (listInRow(context, member)) formInvalid(key, isIdentitySource(source) ? texts.blocked_list_in_row : texts.returned_list_in_row);
    const declared = isIdentitySource(source) ? this.ports.supply.returnedBy(source, field) : undefined;
    if (declared !== undefined) { this.ports.supply.handOver(context, member, required, field.step, declared); return; }
    const handle = member[KEYS.kind] === valueKinds.runtime ? this.ports.runtime.returnedBy(source as RuntimeSource, field) : undefined;
    if (handle !== undefined) { this.ports.runtime.handOver(context, member, required, field.step, handle); return; }
    const { step, returns } = await this.resolved(context, key, field);
    this.ports.registry.record(suppliedInput(context, member, required, step, returns));
  }

  private async fills(context: StepContext, key: string, fill: Readonly<Record<string, ReturnedField>>): Promise<Record<string, FileFill>> {
    const filled: Record<string, FileFill> = {};
    for (const [text, field] of Object.entries(fill)) {
      const given = await this.resolved(context, key, anyRecord(field));
      filled[text] = { ...given, ...oneOf(given.returns) };
    }
    return filled;
  }

  private earlier(context: StepContext, key: string, field: ReturnedField): void {
    const earlier = this.ports.graph.earlierGoals(context);
    if (!earlier.includes(field.step)) formInvalid(key, interleave(reasons.returned_step, [field.step, earlier.join(texts.list_separator)]));
  }

  private async resolved(context: StepContext, key: string, field: ReturnedField): Promise<FileFill> {
    this.earlier(context, key, field);
    const selectable = (await this.ports.corpus.form(this.ports.graph.steps.get(field.step)!.operation)).selectable;
    const [returns, ...others] = resolveSelect(selectable, [field.member]).paths;
    if (returns === undefined || others.length) formInvalid(key, interleave(reasons.returned_member, [field.member, field.step]), returnedFields(selectable));
    return { step: field.step, returns };
  }
}
