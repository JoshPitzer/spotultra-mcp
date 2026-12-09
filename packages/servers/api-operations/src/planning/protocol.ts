import { planningConfig } from "./config.js";

export interface PlanRequestMembers {
  readonly goal: string;
  readonly answers: string;
  readonly expand: string;
  readonly condition_forms_seen: string;
}

export const planRequestMembers: PlanRequestMembers = planningConfig.answers.request;
export { runRequestMembers, runReadMembers, type RunRequestMembers, type RunModeMembers, type RunReadMembers } from "../protocol/runs.js";
