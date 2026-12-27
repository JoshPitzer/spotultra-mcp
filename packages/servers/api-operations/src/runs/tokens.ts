import { inputReference, bindings, type PlanInput, type PlanStep } from "../planning/execution-contract.js";
import type { RunTokenState, RunItemView } from "./state.js";
import { stepSourceKey, listedIn } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import { KEYS, addressParts, addressValue, addressValues, headerValue, interleave, listAddress, returnedValue, shared, slotKeyOf, sourcesConfig, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { RecordToken, Selection, StepResult } from "./types.js";
import type { RunnerDependencies } from "./runner-types.js";

const { codes, texts } = runsConfig;
const { addresses } = sourcesConfig;
const stops = codes.stop_reasons;
const tokenKinds = codes.token_kinds;

export function chosen(token: RecordToken): Selection {
  return { records: [token.record], identities: [token.value], names: [token.name], read: { records: [], complete: true, first_page_only: false, pages: 0 } };
}

export function chosenIn(token: RecordToken, pool: readonly PlanStep[]): Selection {
  const listed = pool.length > 1 ? listedIn(pool, token) : undefined;
  const list = listed === undefined ? undefined : stepSourceKey(listed);
  return list === undefined ? chosen(token) : { ...chosen(token), list };
}

type HandedValue = string | number | (string | number)[];

export function handedScalar(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

export function handable(value: unknown): value is HandedValue {
  return handedScalar(value) || Array.isArray(value) && value.every(handedScalar);
}

function handedValue(body: unknown, path: string): unknown {
  if (!listAddress(path)) return addressValue(body, path);
  const values = addressValues(body, path).filter(handedScalar);
  return values.length ? values : undefined;
}

export class RunTokens {
  private readonly writing: Promise<void>[] = [];

  private readonly run: RunTokenState["view"];

  constructor(private readonly deps: RunnerDependencies, private readonly state: RunTokenState) { this.run = state.view; }

  register(value: RecordToken): string {
    const key = this.deps.store.token(value, this.run.owner);
    this.state.keep(key, value);
    return key;
  }

  save(): void {
    if (this.deps.disk !== undefined) this.writing.push(this.deps.disk.tokens(this.run.id, this.run.tokens));
  }

  issue(value: RecordToken): string {
    const key = this.register(value);
    this.save();
    return key;
  }

  async written(): Promise<void> {
    const pending = this.writing.splice(0);
    await Promise.all(pending);
  }

  token(key: string, ref: string, operation?: string, rechecking = false): RecordToken {
    return this.held(key, ref, operation === undefined ? undefined : (token) => token.operation === operation, rechecking);
  }

  listed(key: string, ref: string, pool: readonly PlanStep[], rechecking = false): { readonly token: RecordToken; readonly step: PlanStep } {
    const token = this.held(key, ref, (found) => listedIn(pool, found) !== undefined, rechecking);
    return { token, step: listedIn(pool, token)! };
  }

  private held(key: string, ref: string, fits: ((token: RecordToken) => boolean) | undefined, rechecking: boolean): RecordToken {
    const local = this.run.tokens.get(key);
    const token = local && (rechecking || local.kind === tokenKinds.record) ? local : this.deps.store.resolve(key, this.run.owner);
    if (token === undefined || fits !== undefined && (token.kind !== tokenKinds.record || !fits(token))) throw new RunStop(stops.token_unknown, interleave(texts.token_unknown, [ref]));
    if (fits !== undefined && !this.run.tokens.has(key)) {
      this.state.keep(key, token);
      if (this.deps.disk) this.writing.push(this.deps.disk.tokens(this.run.id, this.run.tokens));
    }
    return token;
  }

  extract(input: PlanInput, producer: string, returns: string, result: StepResult): unknown {
    const { section, path } = addressParts(returns);
    let value: unknown;
    if (section === addresses.response_section) value = handedValue(result.body, path);
    else value = this.headerValue(result, path, input.member);
    if (value !== undefined && value !== null) return value;
    if (value === null && !input.required) return undefined;
    const incomplete = listAddress(path) && (result.list_complete === false || Object.values(result.lists ?? {}).some((list) => !list.complete));
    throw new RunStop(stops.handed_value_missing, interleave(incomplete ? texts.handed_list_incomplete : texts.handed_value_missing, [input.ref, producer]));
  }

  headerValue(result: StepResult | undefined, name: string, memberAddress: string): unknown {
    return name.toLowerCase() === shared.http.headers.location ? this.locatedValue(result?.located, memberAddress) : headerValue(result?.headers, name);
  }

  private locatedValue(located: StepResult["located"], memberAddress: string): unknown {
    if (located === undefined) return undefined;
    const slot = slotKeyOf(memberAddress, new Set(Object.keys(located)));
    return slot === undefined ? undefined : located[slot];
  }

  handleTokens(item: RunItemView, goal: PlanStep): void {
    const result = item.steps.get(goal.key);
    if (result === undefined) return;
    const tokens: JsonObject = {};
    for (const input of this.run.plan.inputs) {
      if (input.binding?.kind !== bindings.hand_over || input.binding.step !== goal.key) continue;
      try {
        const value = this.extract(input, goal.key, input.binding.returns, result);
        if (value === undefined) continue;
        tokens[input.ref] = this.issue({ kind: tokenKinds.handle, operation: goal.operation, value: value as JsonValue, name: Array.isArray(value) ? value.join(texts.list_separator) : String(value) });
      } catch { continue; }
    }
    for (const followUp of this.run.plan.follow_ups) {
      if (followUp.step !== goal.key) continue;
      for (const binding of followUp.result_context) {
        const value = returnedValue(result.body, binding[KEYS.from_producer], (name) => this.headerValue(result, name, binding[KEYS.input]));
        if (value === undefined || value === null) continue;
        tokens[inputReference(followUp.result_operation, binding[KEYS.input])] = this.issue({ kind: tokenKinds.handle, operation: goal.operation, value: value as JsonValue, name: String(value) });
      }
    }
    if (Object.keys(tokens).length) this.state.handed(result, tokens);
  }
}
