import { interleave, isUnder } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { states } from "./codes.js";
import { AnswerRefusal, type Blocked, type PlanInput, type Question } from "./types.js";

export class PlanInputRegistry {
  private readonly _inputs: PlanInput[] = [];
  private readonly _byRef = new Map<string, PlanInput>();
  private readonly _reopened = new Set<string>();

  get inputs(): readonly PlanInput[] { return this._inputs; }
  get byRef(): ReadonlyMap<string, PlanInput> { return this._byRef; }

  record(input: PlanInput): PlanInput {
    if (this._reopened.delete(input.ref)) { this.replace(input); return input; }
    if (this._byRef.has(input.ref)) throw new Error(interleave(planningConfig.errors.recorded_twice, [input.ref]));
    this._inputs.push(input);
    this._byRef.set(input.ref, input);
    return input;
  }

  reopen(ref: string): void { this._reopened.add(ref); }

  withdraw(ref: string): void {
    const recorded = this._byRef.get(ref);
    if (recorded === undefined) return;
    const { binding: _binding, ...input } = recorded;
    this.replace({ ...input, state: states.unresolved });
  }

  replace(input: PlanInput): void {
    const index = this._inputs.findIndex((entry) => entry.ref === input.ref);
    if (index >= 0) this._inputs[index] = input;
    this._byRef.set(input.ref, input);
  }
}

export class PlanFeedback {
  private readonly _questions: Question[] = [];
  private readonly _blocked: Blocked[] = [];
  private readonly _refused: AnswerRefusal[] = [];

  get questions(): readonly Question[] { return this._questions; }
  get blocked(): readonly Blocked[] { return this._blocked; }
  get refused(): readonly AnswerRefusal[] { return this._refused; }

  constructor(private readonly registry: Pick<PlanInputRegistry, "withdraw">) {}

  wrong(key: string): boolean { return this._refused.some(({ answer }) => answer.refs.some((ref) => isUnder(key, ref))); }

  refuse(...refused: readonly AnswerRefusal[]): void { this._refused.push(...refused); }

  async attempt(unit: () => void | Promise<void>): Promise<boolean> {
    try {
      await unit();
      return true;
    } catch (error) {
      if (!(error instanceof AnswerRefusal)) throw error;
      this.refuse(error);
      for (const ref of error.answer.refs) this.registry.withdraw(ref);
      return false;
    }
  }

  ask(...questions: Question[]): void { this._questions.push(...questions); }
  removeAt(index: number): void { this._questions.splice(index, 1); }
  replaceAt(index: number, question: Question): void { this._questions[index] = question; }

  block(key: string, reason: string, detail: string): void {
    this._blocked.push({ ref: key, reason, detail });
  }
}
