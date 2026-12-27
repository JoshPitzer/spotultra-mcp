import { isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { ADDRESS_ROOT, BODY_ROOT, LOCATIONS } from "../shared/addresses.js";
import { isBinaryBody } from "./binary.js";
import { requestsConfig } from "./config.js";
import { refuseSecrets } from "./credential-refusals.js";
import { deriveDirectDiscriminators } from "./discriminators.js";
import { fixedValueRefusal, fixedValues } from "./fixed-values.js";
import { dataKeys, validateJsonValue } from "./json.js";
import { composeRefused, unknownMember, violationOf } from "./refusal.js";
import { normalizeStructure } from "./structure.js";
import { RequestCompositionError, type ComposeRequestInput, type RequestSlot, type RequestViolation } from "./types.js";
import { validateValue } from "./validation.js";

const errors = requestsConfig.errors;
const { codes } = requestsConfig.violations;

export function requestValues(input: ComposeRequestInput, slots: readonly RequestSlot[]): Record<string, unknown> {
  if (!isPlainJsonObject(input.values)) throw new RequestCompositionError(errors.values_invalid);
  const supplied = dataKeys(input.values);
  if (supplied.length > input.limits.max_slots || slots.length > input.limits.max_slots) throw new RequestCompositionError(errors.slots_limit);
  refuseSecrets(input.contract, input.values, input.stand_ins);
  const values = Object.create(null) as Record<string, unknown>;
  const known = new Map(slots.map((slot) => [slot.key, slot]));
  const fixed = fixedValues(input.contract, slots);
  const open = slots.filter((slot) => !slot.server_owned).map((slot) => slot.key);
  const violations: RequestViolation[] = [];
  const binaryRoot = isBinaryBody(input.contract.body);
  for (const key of supplied) {
    const slot = known.get(key);
    const fixedValue = slot && fixed.get(key);
    if (slot && fixedValue !== undefined) {
      const says = fixedValueRefusal(fixedValue, readOwnDataValue(input.values, key).value);
      if (says !== undefined) violations.push({ key, path: slot.name, code: codes.fixed_value, says });
      continue;
    }
    if (!slot || slot.server_owned) { violations.push(unknownMember(key, slot?.name ?? ADDRESS_ROOT, open)); continue; }
    const raw = readOwnDataValue(input.values, key).value;
    if (binaryRoot && key === BODY_ROOT) { values[key] = raw; continue; }
    validateJsonValue(raw, input.limits.max_value_depth);
    values[key] = normalizeStructure(JSON.parse(JSON.stringify(raw)) as unknown, slot.descriptor, key, slot.name, violations);
  }
  for (const slot of slots) {
    if (slot.descriptor.fixedValue !== undefined) values[slot.key] = slot.descriptor.fixedValue;
  }
  deriveDirectDiscriminators(input.contract, input.enums, values, new Set(known.keys()), violations, input.stand_ins);
  const bodyDemanded = input.contract.body?.required === true || slots.some((slot) => slot.location === LOCATIONS.body && readOwnDataValue(values, slot.key).present);
  for (const slot of slots) {
    const found = readOwnDataValue(values, slot.key);
    if (slot.required && !found.present && (slot.location !== LOCATIONS.body || bodyDemanded)) violations.push(violationOf(slot.descriptor, slot.key, slot.name, codes.missing_required));
    if (!found.present || binaryRoot && slot.key === BODY_ROOT) continue;
    validateValue(found.value, slot.descriptor, slot.key, slot.name, violations, input.stand_ins);
  }
  if (violations.length) throw composeRefused(violations);
  return values;
}
