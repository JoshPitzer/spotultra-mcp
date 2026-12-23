import type { LoadedOperationContract } from "../contracts/index.js";
import { LOCATIONS } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { requestsConfig } from "./config.js";
import { RequestCompositionError, type RequestSlot } from "./types.js";

function suppliedOrigin(value: unknown): URL {
  const base = typeof value === "string" ? URL.parse(value) : null;
  if (base === null || base.protocol !== shared.http.scheme || base.port || ![base.origin, base.origin + shared.paths.separator].includes(String(value).toLowerCase())) throw new RequestCompositionError(requestsConfig.errors.origin_invalid);
  return base;
}

export function requestOrigin(contract: LoadedOperationContract, slots: readonly RequestSlot[], values: Readonly<Record<string, unknown>>): URL {
  const slot = slots.find((entry) => entry.location === LOCATIONS.host);
  return slot === undefined ? new URL(shared.http.origin_prefix + contract.host) : suppliedOrigin(values[slot.key]);
}
