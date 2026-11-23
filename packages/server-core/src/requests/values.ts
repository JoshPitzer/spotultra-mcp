import { isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { ADDRESS_ROOT, BODY_ROOT, LOCATIONS, address } from "../shared/addresses.js";
import { isBinaryBody } from "./binary.js";
import { requestsConfig } from "./config.js";
import { refuseSecrets } from "./credentials.js";
import { deriveDirectDiscriminators } from "./discriminators.js";
import { dataKeys, measure } from "./json.js";
import { normalizeStructure } from "./structure.js";
import { RequestCompositionError, type ComposeRequestInput, type RequestSlot, type RequestViolation } from "./types.js";
import { validateValue } from "./validation.js";

const errors = requestsConfig.errors;
const { codes, bounds, aggregate_key: aggregateKey } = requestsConfig.violations;

function settled(violations: readonly RequestViolation[]): readonly RequestViolation[] {
  const entries = new Map(violations.map((entry) => [JSON.stringify([entry.key, entry.path, entry.code, entry.bound, entry.actual, entry.limit]), entry]));
  return [...entries.entries()].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))).map(([, value]) => value);
}

export function requestValues(input: ComposeRequestInput, slots: readonly RequestSlot[]): Record<string, unknown> {
  if (!isPlainJsonObject(input.values)) throw new RequestCompositionError(errors.values_invalid);
  const supplied = dataKeys(input.values);
  if (supplied.length > input.limits.max_slots || slots.length > input.limits.max_slots) throw new RequestCompositionError(errors.slots_limit);
  refuseSecrets(input.contract, input.values);
  const values = Object.create(null) as Record<string, unknown>;
  const known = new Map(slots.map((slot) => [slot.key, slot]));
  const violations: RequestViolation[] = [];
  const binaryRoot = isBinaryBody(input.contract.body);
  let totalBytes = 0;
  let totalNodes = 0;
  for (const key of supplied) {
    const slot = known.get(key);
    if (!slot || slot.server_owned) { violations.push({ key, path: slot?.name ?? ADDRESS_ROOT, code: codes.unknown_member }); continue; }
    const raw = readOwnDataValue(input.values, key).value;
    if (binaryRoot && key === BODY_ROOT) { values[key] = raw; continue; }
    const measured = measure(raw, input.limits);
    if (measured.bytes > input.limits.max_value_bytes) violations.push({ key, path: slot.name, code: codes.constraint_violated, bound: bounds.max_value_bytes, actual: measured.bytes, limit: input.limits.max_value_bytes });
    totalBytes += measured.bytes;
    totalNodes += measured.nodes;
    values[key] = normalizeStructure(JSON.parse(JSON.stringify(raw)) as unknown, slot.descriptor, key, slot.name, violations);
  }
  if (totalBytes > input.limits.max_values_bytes || totalNodes > input.limits.max_value_nodes) violations.push({ key: aggregateKey, path: ADDRESS_ROOT, code: codes.constraint_violated, bound: totalBytes > input.limits.max_values_bytes ? bounds.max_values_bytes : bounds.max_value_nodes });
  for (const slot of slots) {
    if (slot.descriptor.fixedValue !== undefined) values[slot.key] = slot.descriptor.fixedValue;
  }
  for (const [name, value] of Object.entries(input.fixed_query ?? {})) {
    const key = address(LOCATIONS.query, name);
    const slot = known.get(key);
    if (!slot || slot.location !== LOCATIONS.query) throw new RequestCompositionError(errors.fixed_query_invalid);
    if (supplied.includes(key)) violations.push({ key, path: name, code: codes.unknown_member });
    if (slot.descriptor.fixedValue !== undefined && slot.descriptor.fixedValue !== value) throw new RequestCompositionError(errors.fixed_query_invalid);
    values[key] = value;
  }
  deriveDirectDiscriminators(input.contract, input.enums, values, new Set(known.keys()), new Set(supplied), violations);
  const bodyDemanded = input.contract.body?.required === true || slots.some((slot) => slot.location === LOCATIONS.body && readOwnDataValue(values, slot.key).present);
  for (const slot of slots) {
    const found = readOwnDataValue(values, slot.key);
    if (slot.required && !found.present && (slot.location !== LOCATIONS.body || bodyDemanded)) violations.push({ key: slot.key, path: slot.name, code: codes.missing_required });
    if (!found.present || binaryRoot && slot.key === BODY_ROOT) continue;
    validateValue(found.value, slot.descriptor, slot.key, slot.name, violations, input.limits);
  }
  if (violations.length) throw new RequestCompositionError(errors.compose_refused, settled(violations));
  return values;
}
