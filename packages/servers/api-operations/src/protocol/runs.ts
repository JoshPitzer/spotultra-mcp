import argumentNames from "../../config/protocol/runs.json" with { type: "json" };

export interface RunModeMembers {
  readonly confirm: string;
  readonly continue: string;
  readonly discard: string;
  readonly read: string;
  readonly status: string;
  readonly wait: string;
  readonly cancel: string;
}

export interface RunReadMembers {
  readonly offset: string;
  readonly limit: string;
  readonly step: string;
  readonly records_read: string;
  readonly choices: string;
  readonly evidence: string;
  readonly targets: string;
  readonly confirmation: string;
  readonly items: string;
  readonly not_completed: string;
}

export interface RunRequestMembers {
  readonly run_id: string;
  readonly plan_sha256: string;
  readonly start_token: string;
  readonly modes: RunModeMembers;
  readonly read: RunReadMembers;
}

export const runReadMembers: RunReadMembers = argumentNames.read;
export const runRequestMembers: RunRequestMembers = {
  run_id: argumentNames.run_id,
  plan_sha256: argumentNames.plan_sha256,
  start_token: argumentNames.start_token,
  modes: argumentNames.modes,
  read: runReadMembers,
};
