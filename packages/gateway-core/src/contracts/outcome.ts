import { contractsConfig } from "./config.js";
import { GatewayError } from "./errors.js";
import type { JsonObject } from "./types.js";

const { execution_outcomes: outcomes, outcome_members: members } = contractsConfig.replies;

function marked(error: GatewayError, facts: JsonObject): GatewayError {
  return new GatewayError(error.code, error.message, { ...error.details, ...facts });
}

export function notStarted(error: GatewayError): GatewayError {
  return marked(error, { [members.execution_outcome]: outcomes.not_started });
}

export function attempted(error: GatewayError): GatewayError {
  return error.details?.[members.execution_outcome] === outcomes.not_started ? error : marked(error, { [members.execution_outcome]: outcomes.not_established });
}

export function completed(error: GatewayError): GatewayError {
  return marked(error, { [members.upstream_call_completed]: true });
}

export function callSent({ details = {} }: GatewayError): boolean {
  const outcome = details[members.execution_outcome];
  return outcome !== undefined && outcome !== outcomes.not_started || details[members.upstream_call_completed] === true;
}
