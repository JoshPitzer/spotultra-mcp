import type { OpenObjectFilter, ProjectedCandidate, ProjectionResult } from "./types.js";
import { deepFreeze } from "./json.js";
import { responsesConfig } from "./config.js";

const { projection } = responsesConfig;

export type ProjectionAttempt = ProjectionResult | {
  readonly candidate: ProjectedCandidate;
  readonly byteLength: number;
  readonly leftOutObjects: ReadonlyMap<unknown, number>;
} | "over_budget";

const everyOpenObject: OpenObjectFilter = () => true;
const noOpenObject: OpenObjectFilter = () => false;

function fitsBudget(outcome: ProjectionAttempt, maxBytes: number): boolean {
  return outcome !== "over_budget" && (!("candidate" in outcome) || outcome.byteLength <= maxBytes);
}

function bisect(first: number, last: number, goesUp: (middle: number) => boolean | undefined): void {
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

function searchOpenObjects(maxBytes: number, attempt: (keeps: OpenObjectFilter) => ProjectionAttempt, holdsOpenObject: () => boolean): ProjectionAttempt {
  const whole = attempt(everyOpenObject);
  if (fitsBudget(whole, maxBytes) || !holdsOpenObject()) return whole;
  const bare = attempt(noOpenObject);
  if (bare === "over_budget" || !("candidate" in bare) || !fitsBudget(bare, maxBytes)) return bare;
  const largest = [...bare.leftOutObjects].sort(([, first], [, second]) => second - first).map(([value]) => value);
  let best: ProjectionAttempt = bare;
  bisect(1, largest.length - 1, (count) => {
    const left = new Set(largest.slice(0, count));
    const outcome = attempt((value) => !left.has(value));
    if (!fitsBudget(outcome, maxBytes)) return true;
    best = outcome;
    return false;
  });
  return best;
}

export function searchProjectionBudget(
  maxItems: number,
  maxBytes: number,
  attempt: (itemLimit: number, keeps: OpenObjectFilter) => ProjectionAttempt,
  holdsOpenObject: () => boolean,
  singleCollection: (candidate: ProjectedCandidate) => boolean,
  refuseTooLarge: (overBytes: number | undefined) => ProjectionResult,
  itemCeiling: () => number,
): ProjectionResult {
  const first = searchOpenObjects(maxBytes, (keeps) => attempt(maxItems, keeps), holdsOpenObject);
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
    const outcome = attempt(itemLimit, noOpenObject);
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
