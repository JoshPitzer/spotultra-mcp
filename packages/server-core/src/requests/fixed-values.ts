import type { JsonScalar, LoadedOperationContract } from "../contracts/index.js";
import { LOCATIONS, address } from "../shared/addresses.js";
import { interleave } from "../shared/interleave.js";
import { sameJson, type JsonValue } from "../shared/json.js";
import { requestsConfig } from "./config.js";
import type { RequestSlot } from "./types.js";

export function fixedValues(contract: LoadedOperationContract, slots: readonly Pick<RequestSlot, "key" | "descriptor">[]): ReadonlyMap<string, JsonScalar> {
  const fixed = new Map<string, JsonScalar>();
  for (const { key, descriptor } of slots) if (descriptor.fixedValue !== undefined) fixed.set(key, descriptor.fixedValue);
  for (const { path, derivedValue } of contract.requestDiscriminators ?? []) if (derivedValue !== undefined) fixed.set(address(LOCATIONS.body, path), derivedValue);
  return fixed;
}

export function fixedValueRefusal(fixed: JsonValue, given: unknown): string | undefined {
  return sameJson(given, fixed) ? undefined : interleave(requestsConfig.fixed_values.refused, [JSON.stringify(fixed), typeof fixed]);
}
