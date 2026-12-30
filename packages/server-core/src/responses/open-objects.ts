import type { ProjectionContext } from "./types.js";
import { isOpenObject, jsonBytes, type ResponseDescriptor, type ResponseMember } from "../contracts/index.js";
import { addScalarBytes } from "./budget.js";

export function projectOpenObject(path: string, value: unknown, context: ProjectionContext): unknown {
  const bytes = jsonBytes(value);
  if (!context.keepsOpenObject(value)) {
    context.leftOutObjects.set(value, bytes);
    context.truncatedSeen.add(path);
    return undefined;
  }
  addScalarBytes(context, bytes);
  return value;
}

export function holdsOpenObject(descriptor: ResponseDescriptor | ResponseMember): boolean {
  return isOpenObject(descriptor) || descriptor.items !== undefined && holdsOpenObject(descriptor.items) || descriptor.members?.some(holdsOpenObject) === true;
}
