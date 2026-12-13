import type { ProjectedCandidate, ProjectionResult } from "./types.js";
import { deepFreeze } from "./json.js";
import { responsesConfig } from "./config.js";

const { projection } = responsesConfig;

export type ProjectionAttempt = ProjectionResult | { readonly candidate: ProjectedCandidate; readonly byteLength: number } | "over_budget";

export function searchProjectionBudget(
  maxItems: number,
  maxBytes: number,
  attempt: (itemLimit: number) => ProjectionAttempt,
  singleCollection: (candidate: ProjectedCandidate) => boolean,
  refuseTooLarge: (overBytes: number | undefined) => ProjectionResult,
  itemCeiling: () => number,
): ProjectionResult {
  const first = attempt(maxItems);
  if (first !== "over_budget" && !("candidate" in first)) {
    return first;
  }
  if (first !== "over_budget" && first.byteLength <= maxBytes) {
    return deepFreeze(first.candidate);
  }
  const overBytes = first === "over_budget" ? undefined : first.byteLength;
  const tooLarge = (): ProjectionResult => refuseTooLarge(overBytes);

  if (first !== "over_budget" && !singleCollection(first.candidate)) {
    return tooLarge();
  }

  let low = 0;
  let high = Math.min(maxItems, itemCeiling()) - 1;
  let best: ProjectedCandidate | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / projection.item_limit_search_divisor);
    const outcome = attempt(middle);
    if (outcome !== "over_budget" && !("candidate" in outcome)) {
      return outcome;
    }
    const fits = outcome !== "over_budget" && outcome.byteLength <= maxBytes && singleCollection(outcome.candidate);
    if (fits) {
      best = (outcome as { candidate: ProjectedCandidate }).candidate;
      low = middle + 1;
      continue;
    }
    high = middle - 1;
  }
  return best === null ? tooLarge() : deepFreeze(best);
}
