import { buildPlan, parsePlanRequest } from "../../dist/src/planning/index.js";

export function createRunStarter(corpus, runner, context, signal) {
  return async function start(goal, answers) {
    const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    return runner.handle({ plan_sha256: plan.plan_sha256, goal, answers }, context, signal);
  };
}
