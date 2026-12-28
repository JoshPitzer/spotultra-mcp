import { bisect, type ProjectionAttempt } from "./budget-search.js";
import type { OpenObjects, ProjectionContext } from "./types.js";
import { isOpenObject, jsonBytes, type ResponseDescriptor, type ResponseMember } from "../contracts/index.js";
import { addScalarBytes } from "./budget.js";

export function projectOpenObject(path: string, value: unknown, context: ProjectionContext): unknown {
  const bytes = jsonBytes(value);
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
  bisect(1, largest.length - 1, (count) => {
    const left = new Set(largest.slice(0, count));
    const outcome = attempt({ kept: (value) => !left.has(value), leftOut: new Map() });
    if (!fits(outcome)) return true;
    best = outcome;
    return false;
  });
  return best;
}
