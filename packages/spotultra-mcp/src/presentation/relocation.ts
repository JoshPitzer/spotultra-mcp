import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { CliSettings } from "../configuration/types.js";
import { dataConfig } from "../data/config.js";
import { relocate as relocateData, RelocationRefusal, type RelocationReason, type RelocationInput as DataRelocationInput } from "../data/relocation.js";
import { quoteArgument } from "../shared/launcher.js";

const settings = dataConfig.relocation;

export interface RelocationInput extends DataRelocationInput {
  readonly record: string;
  readonly program: string;
  readonly flags: CliSettings["flags"];
  readonly reasons: Readonly<Record<string, string>>;
  readonly cli?: string;
}

export interface Relocation {
  readonly moved?: JsonObject;
  readonly previous_data_root?: JsonObject;
}

export async function relocate(input: RelocationInput): Promise<Relocation> {
  const values = {
    program: input.program,
    record: input.record,
    to: input.to,
    from: input.from ?? "",
    target_argument: quoteArgument(input.to),
    to_argument: quoteArgument(input.to),
    move_flag: input.flags.move_data,
    leave_flag: input.flags.leave_old_data,
    ...(input.cli === undefined ? {} : { cli: quoteArgument(input.cli) }),
  };
  const reasonFor = (reason: RelocationReason): string => input.reasons[reason.code] ?? (reason.code || String(reason.error));
  let outcome;
  try {
    outcome = await relocateData({ from: input.from, to: input.to, choice: input.choice, layout: input.layout });
  } catch (error) {
    if (!(error instanceof RelocationRefusal)) throw error;
    const refusal = Object.values(settings.refusals).find((candidate) => candidate.code === error.code);
    if (refusal === undefined) throw error;
    const facts = error.facts;
    throw new GatewayError(refusal.code, fill(refusal.message, {
      ...values, from: facts.from, to: facts.to,
      ...(facts.entries === undefined ? {} : { entries: facts.entries.join(settings.list_separator) }),
      ...(facts.reason === undefined ? {} : { reason: reasonFor(facts.reason) }),
    }));
  }
  if (outcome.moved !== undefined) {
    const { reason, ...moved } = outcome.moved;
    const filled = { ...values, ...moved, reason: reason === undefined ? "" : reasonFor(reason) };
    const steps = [fill(moved.old_folder === "removed" ? settings.messages.moved : settings.messages.left_behind, filled), ...(input.cli === undefined ? [] : [fill(settings.messages.cli, filled)])];
    return { moved: { ...moved, next_step: steps.join(settings.step_separator) } };
  }
  if (outcome.previous_data_root !== undefined) {
    const previous = outcome.previous_data_root;
    const filled = { ...values, from: previous.path, entries: previous.user_content.join(settings.list_separator) };
    return { previous_data_root: { ...previous, user_content: [...previous.user_content], next_step: fill(previous.safe_to_delete ? settings.messages.previous_safe : settings.messages.previous_kept, filled) } };
  }
  return {};
}
