import type { InvocationContext } from "../../ports/index.js";
import { ARRAY_SUFFIX, BODY_PREFIX, MEMBER_SEPARATOR, RESPONSE_PREFIX, arrayItems, memberPrefix, valueAt } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import { isObject } from "../../shared/json.js";
import { pattern } from "../../shared/pattern.js";
import { responseCollection } from "../collection.js";
import { OperationExecutorError } from "../errors.js";
import { executorConfig } from "./config.js";
import { continuationOf, saved, storedBody, type StoredReadDependencies } from "./stored-read.js";

const codes = executorConfig.codes;
const references = executorConfig.references;
const args = executorConfig.arguments;
const handlePattern = pattern(shared.patterns.sha256_hex);

function within(path: string, outer: string): boolean {
  return path === outer || path.startsWith(memberPrefix(outer)) || path.startsWith(arrayItems(outer));
}

function refuseReference(slot: string, message: string): never {
  throw new OperationExecutorError(codes.reference_invalid, { slot, message });
}

export async function referencedValues(parts: StoredReadDependencies, given: unknown, supplied: Readonly<Record<string, unknown>>, context: InvocationContext): Promise<Record<string, unknown>> {
  if (!isObject(given)) throw new OperationExecutorError(codes.reference_invalid, { message: references.form });
  const values: Record<string, unknown> = {};
  for (const [slot, reference] of Object.entries(given)) {
    const handle = isObject(reference) ? reference[args.reference.result] : undefined;
    const path = isObject(reference) ? reference[args.reference.path] : undefined;
    if (!isObject(reference) || typeof handle !== "string" || !handlePattern.test(handle) || typeof path !== "string") refuseReference(slot, references.form);
    if (!slot.startsWith(BODY_PREFIX)) refuseReference(slot, references.not_body);
    if (Object.hasOwn(supplied, slot)) refuseReference(slot, references.slot_twice);
    const { ticket, variant } = await saved(parts, handle, context);
    if (!path.startsWith(RESPONSE_PREFIX) || path.includes(ARRAY_SUFFIX) || !variant.selectablePaths.some((candidate) => within(candidate, path))) refuseReference(slot, references.path);
    if ((variant.credentialMaterialWithheld ?? []).some((withheld) => within(withheld, path) || within(path, withheld))) refuseReference(slot, references.withheld);
    const body = await storedBody(parts, ticket, responseCollection(variant), continuationOf(variant));
    const value = valueAt(body, path.slice(RESPONSE_PREFIX.length).split(MEMBER_SEPARATOR));
    if (value === undefined) refuseReference(slot, references.missing);
    values[slot] = value;
  }
  return values;
}
