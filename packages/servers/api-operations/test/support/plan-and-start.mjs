import { buildPlan, parsePlanRequest } from "../../dist/src/planning/index.js";

export function createRunStarter(corpus, runner, context, signal) {
  return async function start(goal, answers, extra = {}, caller = context) {
    await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    return runner.handle({ goal, answers, ...extra }, caller, signal);
  };
}
