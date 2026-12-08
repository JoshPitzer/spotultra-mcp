import type { Blocked, PlanInput, Question } from "./types.js";

export class PlanInputRegistry {
  private readonly _inputs: PlanInput[] = [];
  private readonly _byRef = new Map<string, PlanInput>();

  get inputs(): readonly PlanInput[] { return this._inputs; }
  get byRef(): ReadonlyMap<string, PlanInput> { return this._byRef; }

  record(input: PlanInput): PlanInput {
    this._inputs.push(input);
    this._byRef.set(input.ref, input);
    return input;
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

  get questions(): readonly Question[] { return this._questions; }
  get blocked(): readonly Blocked[] { return this._blocked; }

  ask(...questions: Question[]): void { this._questions.push(...questions); }
  removeAt(index: number): void { this._questions.splice(index, 1); }
  replaceAt(index: number, question: Question): void { this._questions[index] = question; }

  block(key: string, reason: string, detail: string): void {
    this._blocked.push({ ref: key, reason, detail });
  }
}
