import { planningConfig } from "./config.js";

export interface PlanRequestMembers {
  readonly goal: string;
  readonly answers: string;
  readonly expand: string;
}

export const planRequestMembers: PlanRequestMembers = planningConfig.answers.request;
export { runRequestMembers, runReadMembers, type RunRequestMembers, type RunModeMembers, type RunReadMembers } from "../protocol/runs.js";
