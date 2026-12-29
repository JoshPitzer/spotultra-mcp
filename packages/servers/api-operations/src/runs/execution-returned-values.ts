import { handedFields, takes, type FileFill, type PlanInput, type PlanStep } from "../planning/execution-contract.js";
import { KEYS, addressParts, canonicalJson, catalogConfig, interleave, isArrayMember, isUnder, sourcesConfig, type InvocationOutcome, type JsonObject } from "@spotultra/server-core";
import type { ProgressItem, ReturnedValuesCapability, RunSelectionState } from "./state.js";
import { runsConfig } from "./config.js";
import { choiceScope, runsOnce } from "./run-facts.js";
import type { Lacking, RecordToken, Returned, StepResult, Undecided } from "./types.js";
import type { RunCatalog } from "./execution-catalog.js";
import { RunStop } from "./run-errors.js";
import { choiceName, choiceQuestion, recordsHeld, takenLists, type TakenList } from "./returned-records.js";
import { handable, type RunTokens } from "./tokens.js";
import { observedConditions } from "./selection-evidence.js";
import { valuesSeen } from "./selection-explanation.js";

const { codes, members, texts } = runsConfig;
const sections = members.sections;
const stops = codes.stop_reasons;
const tokenKinds = codes.token_kinds;
const responses = sourcesConfig.addresses.response_section;
const effects = catalogConfig.effects;

type ReadOutcome = Pick<InvocationOutcome, "complete" | "result">;

interface HandedPlace {
  readonly input: PlanInput;
  readonly handed: FileFill;
  readonly place: Omit<Returned, "value">;
}

function pathOf({ handed }: HandedPlace): string {
  return addressParts(handed.returns).path;
}

function placeKey({ place, handed }: HandedPlace): string {
  return canonicalJson([place.ref, place.text ?? null, handed.returns, handed.takes ?? null]);
}

function takesOne({ handed }: HandedPlace): boolean {
  return handed.takes === takes.one;
}

function fillsOf(taken: readonly HandedPlace[], paths: readonly string[]): string[] {
  return [...new Set(taken.filter((entry) => paths.includes(pathOf(entry))).map(({ input }) => input.ref))];
}

function filled(taken: readonly HandedPlace[], values: JsonObject): Returned[] {
  return taken.flatMap((entry) => {
    const value = values[pathOf(entry)];
    return value === undefined ? [] : [{ ...entry.place, value }];
  });
}

export class RunReturnedValues {
  constructor(private readonly run: ReturnedValuesCapability, private readonly tokens: Pick<RunTokens, "extract" | "offer" | "save" | "token">, private readonly catalog: Pick<RunCatalog, "lists">, private readonly selections: Pick<RunSelectionState, "accept">) {}

  collect(item: ProgressItem, goal: PlanStep, result: StepResult, body: unknown, outcome: ReadOutcome): void {
    const places = this.places(goal);
    result.collected = places.map(placeKey);
    if (places.length === 0) return;
    const values: Returned[] = [];
    const undecided: Undecided[] = [];
    const lacking: Lacking[] = [];
    for (const entry of places.filter((place) => !takesOne(place))) {
      try {
        const value = this.tokens.extract(entry.input, entry.handed, { ...result, body });
        if (handable(value)) values.push({ ...entry.place, value });
      } catch (error) {
        if (!(error instanceof RunStop)) throw error;
        lacking.push({ refs: [entry.input.ref], ...(isArrayMember(entry.handed.returns) ? this.nothing(item, goal, outcome, recordsHeld(body, pathOf(entry))) : { says: texts.returned_no_value }) });
      }
    }
    const taken = places.filter(takesOne);
    for (const list of takenLists(goal, body, this.catalog.lists(goal.operation), responses, taken.map(pathOf), (ref) => this.picked(item, goal, ref))) {
      const [choice, ...others] = list.choices;
      if (list.missing.length) lacking.push({ refs: fillsOf(taken, list.missing), says: texts.returned_chosen_without_value });
      if (choice === undefined) lacking.push({ refs: fillsOf(taken, list.paths), ...this.nothing(item, goal, outcome, list.read) });
      else if (others.length === 0 && !list.gone) values.push(...filled(taken, choice.values));
      else undecided.push({ ref: list.ref, read: list.read, gone: list.gone, tokens: this.offered(goal, list) });
    }
    if (values.length) result.returned = values;
    if (undecided.length) result.undecided = undecided;
    if (lacking.length) result.lacking = lacking;
  }

  require(item: ProgressItem, goal: PlanStep, result: Readonly<StepResult>): void {
    if (item.withheld !== undefined) return;
    this.requireValues(item, goal, result);
    this.requireChoice(item, goal, result);
  }

  outdated(goal: PlanStep, { collected }: Readonly<StepResult>): boolean {
    return collected !== undefined && this.places(goal).some((entry) => !collected.includes(placeKey(entry)));
  }

  lacking(goal: PlanStep, result: Readonly<StepResult>): readonly Lacking[] {
    const waiting = new Set(this.places(goal).map(({ input }) => input.ref));
    return (result.lacking ?? []).map((entry) => ({ ...entry, refs: entry.refs.filter((ref) => waiting.has(ref)) })).filter(({ refs }) => refs.length > 0);
  }

  decide(item: ProgressItem, goal: PlanStep, result: StepResult, ref: string, token: string): void {
    const chosen = this.tokens.token(token, ref).value as JsonObject;
    result.returned = [...result.returned ?? [], ...filled(this.places(goal).filter(takesOne), chosen)];
    result.undecided = (result.undecided ?? []).filter((entry) => entry.ref !== ref);
    this.selections.accept(ref, undefined, () => ({ ref, token, scope: this.scope(item, goal) }));
  }

  private requireValues(item: ProgressItem, goal: PlanStep, result: Readonly<StepResult>): void {
    const lacking = this.lacking(goal, result);
    const [first] = lacking;
    if (first === undefined) return;
    const waiting = new Set(lacking.flatMap(({ refs }) => refs));
    const inputs = [...new Set([...waiting].map((ref) => this.answered(ref)))];
    const steps = [...new Set(this.run.plan.inputs.filter(({ ref }) => waiting.has(ref)).map(({ step }) => step))];
    const lists = goal.repeat === undefined ? (goal.own ?? []).map((own) => own.ref) : [];
    const says = interleave(texts.returned_nothing, [this.named(goal, item), goal.operation, first.says, inputs.join(texts.list_separator), this.waysOn(goal)]);
    const condition = lists.length ? interleave(texts.other_condition, [lists.join(texts.list_separator)]) : "";
    throw new RunStop(stops.returned_nothing, says + condition + (first.seen ?? ""), undefined, undefined, { step: goal.key, inputs, lists, steps });
  }

  private requireChoice(item: ProgressItem, goal: PlanStep, result: Readonly<StepResult>): void {
    const [open] = result.undecided ?? [];
    const offered = (open?.tokens ?? []).map((key) => [key, this.tokens.token(key, open!.ref)] as const);
    const [first] = offered;
    if (open === undefined || first === undefined) return;
    const [, { list: records, value }] = first;
    const list = this.catalog.lists(goal.operation).find((entry) => entry[KEYS.records] === records);
    const fills = fillsOf(this.places(goal).filter(takesOne), Object.keys(value as JsonObject));
    const question = choiceQuestion({ step: goal, named: this.named(goal, item), ref: open.ref, list, fills, read: open.read, gone: open.gone, offered, scope: this.itemScope(item, goal) });
    throw new RunStop(stops.several_matches, question.ask, question);
  }

  private answered(ref: string): string {
    return Object.keys(this.run.request.answers).find((key) => isUnder(ref, key)) ?? ref;
  }

  private nothing(item: ProgressItem, goal: PlanStep, { complete, result }: ReadOutcome, read: number): Omit<Lacking, "refs"> {
    if (complete === false) return { says: texts.returned_incomplete };
    if (read > 0) return { says: interleave(texts.returned_without_value, [String(read)]) };
    const whole = result?.[sections.records_read];
    return typeof whole === "number" && whole > 0 ? { says: interleave(texts.returned_none_meeting, [String(whole)]), seen: this.seen(item, goal) } : { says: texts.returned_no_records };
  }

  private seen(item: ProgressItem, goal: PlanStep): string {
    return (goal.own ?? []).flatMap(({ key, source, where }) => {
      const read = this.run.ownReads.get(key)?.get(item.index)?.read;
      return read === undefined ? [] : observedConditions(goal, source, read, where).map(({ member, values }) => valuesSeen(member, values));
    }).join("");
  }

  private waysOn(goal: PlanStep): string {
    if (goal.effect !== effects.read) return goal.repeat === undefined ? texts.give_values : texts.give_values_for_every;
    return interleave(goal.repeat === undefined ? texts.read_again : texts.read_again_only, [goal.key]);
  }

  private offered(goal: PlanStep, list: TakenList): readonly string[] {
    const tokens = list.choices.map((choice) => this.tokens.offer({ kind: tokenKinds.choice, operation: goal.operation, list: list.records, value: choice.values, record: choice.record, name: choiceName(goal.operation, list, choice) }));
    this.tokens.save();
    return tokens;
  }

  private picked(item: ProgressItem, goal: PlanStep, ref: string): RecordToken | undefined {
    const pick = this.run.picks.findLast((entry) => entry.ref === ref && entry.scope === this.scope(item, goal));
    return pick === undefined ? undefined : this.tokens.token(pick.token, ref);
  }

  private named(goal: PlanStep, item: ProgressItem): string {
    return item.name.length ? interleave(texts.returned_for, [goal.key, item.name]) : goal.key;
  }

  private itemScope(item: ProgressItem, goal: PlanStep): JsonObject {
    return this.sharedByRun(goal) ? {} : { request_item: item.index, selection_scope: choiceScope(this.run, item, undefined), item: item.name };
  }

  private scope(item: ProgressItem, goal: PlanStep): string {
    return this.sharedByRun(goal) ? goal.key : choiceScope(this.run, item, undefined);
  }

  private sharedByRun(goal: PlanStep): boolean {
    return this.run.plan.set === undefined || runsOnce(this.run, goal.key);
  }

  private places(goal: PlanStep): readonly HandedPlace[] {
    return this.run.plan.inputs.flatMap((input) => handedFields(input.binding)
      .filter((handed) => handed.step === goal.key)
      .map((handed) => ({ input, handed, place: { ref: input.ref, ...(handed.text === undefined ? {} : { text: handed.text }) } })));
  }
}
