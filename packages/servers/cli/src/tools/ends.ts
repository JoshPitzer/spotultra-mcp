import { failureOf, type Reply } from "../operations/call.js";
import { failed, uncertain, type Final } from "../work/steps.js";

export function endOf(answer: Reply): Final {
  const error = failureOf(answer);
  return answer.uncertain ? uncertain(error) : failed(error);
}
