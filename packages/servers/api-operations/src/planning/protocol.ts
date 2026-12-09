import { planningConfig } from "./config.js";

export interface PlanRequestMembers {
  readonly goal: string;
  readonly answers: string;
  readonly expand: string;
  readonly condition_forms_seen: string;
}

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

export const planRequestMembers: PlanRequestMembers = planningConfig.answers.request;
export const runReadMembers: RunReadMembers = planningConfig.arguments.read;
export const runRequestMembers: RunRequestMembers = {
  run_id: planningConfig.arguments.run_id,
  plan_sha256: planningConfig.arguments.plan_sha256,
  start_token: planningConfig.arguments.start_token,
  modes: planningConfig.arguments.modes,
  read: runReadMembers,
};
