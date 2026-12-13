import { planningConfig } from "./config.js";

interface PlanRequestMembers {
  readonly goal: string;
  readonly answers: string;
  readonly expand: string;
  readonly lists: string;
}

export const planRequestMembers: PlanRequestMembers = planningConfig.answers.request;
export const answerModes = planningConfig.answers.modes;
export const recordForms = planningConfig.refs.element_forms;
export const replyMembers = planningConfig.refs.replies;
