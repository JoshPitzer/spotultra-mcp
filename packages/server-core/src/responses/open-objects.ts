import type { ProjectionAttempt } from "./budget-search.js";
import type { OpenObjects, ProjectionContext } from "./types.js";
import { isOpenObject, utf8Bytes, type ResponseDescriptor, type ResponseMember } from "../contracts/index.js";
import { addScalarBytes } from "./budget.js";
import { responsesConfig } from "./config.js";

const { projection } = responsesConfig;

export function projectOpenObject(path: string, value: unknown, context: ProjectionContext): unknown {
  const bytes = utf8Bytes(JSON.stringify(value));
  if (!context.openObjects.kept(value)) {
    context.openObjects.leftOut.set(value, bytes);
    context.truncatedSeen.add(path);
    return undefined;
  }
  addScalarBytes(context, bytes);
  return value;
}

export function holdsOpenObject(descriptor: ResponseDescriptor | ResponseMember): boolean {
  return isOpenObject(descriptor) || descriptor.items !== undefined && holdsOpenObject(descriptor.items) || descriptor.members?.some(holdsOpenObject) === true;
}

export function everyOpenObject(): OpenObjects {
  return { kept: () => true, leftOut: new Map() };
}

export function noOpenObject(): OpenObjects {
  return { kept: () => false, leftOut: new Map() };
}

export function leaveOutLargest(without: OpenObjects, attempt: (openObjects: OpenObjects) => ProjectionAttempt, fits: (outcome: ProjectionAttempt) => boolean): ProjectionAttempt | undefined {
  const largest = [...without.leftOut].sort(([, first], [, second]) => second - first).map(([value]) => value);
  let best: ProjectionAttempt | undefined;
  let low = 1;
  let high = largest.length - 1;
  while (low <= high) {
    const count = Math.floor((low + high) / projection.item_limit_search_divisor);
    const left = new Set(largest.slice(0, count));
    const outcome = attempt({ kept: (value) => !left.has(value), leftOut: new Map() });
    if (fits(outcome)) {
      best = outcome;
      high = count - 1;
    } else low = count + 1;
  }
  return best;
}
