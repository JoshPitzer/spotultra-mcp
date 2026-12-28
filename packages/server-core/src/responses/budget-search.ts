import type { ProjectedCandidate, ProjectionResult } from "./types.js";
import { deepFreeze } from "./json.js";
import { responsesConfig } from "./config.js";

const { projection } = responsesConfig;

export type ProjectionAttempt = ProjectionResult | { readonly candidate: ProjectedCandidate; readonly byteLength: number } | "over_budget";

export function fitsBudget(outcome: ProjectionAttempt, maxBytes: number): boolean {
  return outcome !== "over_budget" && (!("candidate" in outcome) || outcome.byteLength <= maxBytes);
}

export function bisect(first: number, last: number, goesUp: (middle: number) => boolean | undefined): void {
  let low = first;
  let high = last;
  while (low <= high) {
    const middle = Math.floor((low + high) / projection.search_divisor);
    const up = goesUp(middle);
    if (up === undefined) return;
    if (up) low = middle + 1;
    else high = middle - 1;
  }
}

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
  if (first !== "over_budget" && fitsBudget(first, maxBytes)) {
    return deepFreeze(first.candidate);
  }
  const overBytes = first === "over_budget" ? undefined : first.byteLength;
  const tooLarge = (): ProjectionResult => refuseTooLarge(overBytes);

  if (first !== "over_budget" && !singleCollection(first.candidate)) {
    return tooLarge();
  }

  let refusal: ProjectionResult | undefined;
  let best: ProjectedCandidate | undefined;
  bisect(0, Math.min(maxItems, itemCeiling()) - 1, (itemLimit) => {
    const outcome = attempt(itemLimit);
    if (outcome === "over_budget") return false;
    if (!("candidate" in outcome)) {
      refusal = outcome;
      return undefined;
    }
    const fits = fitsBudget(outcome, maxBytes) && singleCollection(outcome.candidate);
    if (fits) best = outcome.candidate;
    return fits;
  });
  return refusal ?? (best === undefined ? tooLarge() : deepFreeze(best));
}
