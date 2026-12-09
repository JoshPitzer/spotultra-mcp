import type { ContractValidationContext } from "../validation/options.js";
import { requireSafeControlPath } from "./paths.js";
import type { OperationIdentityReference, SlotBinding } from "../model/types.js";
import { LOCATION_BINDING_PREFIX, LOCATION_SEPARATOR } from "../../shared/addresses.js";
import { CLOSED_KEYS, KEYS, PATTERNS } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isPlainJsonArray, isPlainJsonObject, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";

export function loadIdentityReference(obj: object): OperationIdentityReference {
  requireClosedKeys(obj, CLOSED_KEYS.identity_reference);
  const plane = requireString(obj, KEYS.plane);
  const spotultraId = requireString(obj, KEYS.spotultra_id);
  if (!PATTERNS.plane.test(plane) || !PATTERNS.spotultra_id.test(spotultraId)) {
    fail();
  }
  return Object.freeze({ plane, spotultraId });
}

export function readIdentityReference(obj: object): OperationIdentityReference {
  return loadIdentityReference(Object.assign(Object.create(null), {
    [KEYS.plane]: readOwnDataValue(obj, KEYS.plane).value,
    [KEYS.spotultra_id]: readOwnDataValue(obj, KEYS.spotultra_id).value,
  }) as object);
}

export function slotPath(address: string): string {
  return address.slice(address.indexOf(LOCATION_SEPARATOR) + 1);
}

export function loadBindings(context: ContractValidationContext, value: unknown, locationSource: boolean, responseSource = false): readonly SlotBinding[] {
  if (!isPlainJsonArray(value, context.limits.maxBindings) || value.length === 0) {
    fail();
  }
  const result: SlotBinding[] = [];
  const seenFrom = new Set<string>();
  const seenTo = new Set<string>();
  for (const raw of value) {
    if (!isPlainJsonObject(raw)) {
      fail();
    }
    requireClosedKeys(raw, CLOSED_KEYS.binding);
    const from = requireString(raw, KEYS.from);
    const to = requireString(raw, KEYS.to);
    if (!PATTERNS.slot_address.test(to)) {
      fail();
    }
    requireSafeControlPath(context, slotPath(to));
    if (locationSource && PATTERNS.location_binding_source.test(from)) {
      const slot = from.slice(LOCATION_BINDING_PREFIX.length);
      if (slot !== to || !PATTERNS.safe_name_segment.test(slotPath(slot))) {
        fail();
      }
    } else {
      if (!PATTERNS.slot_address.test(from) && !(responseSource && PATTERNS.response_binding_source.test(from))) {
        fail();
      }
      requireSafeControlPath(context, slotPath(from));
    }
    if (seenFrom.has(from) || seenTo.has(to)) {
      fail();
    }
    seenFrom.add(from);
    seenTo.add(to);
    result.push(Object.freeze({ from, to }));
  }
  return Object.freeze(result);
}
