import type { JsonObject } from "@spotultra/gateway-core";
import type { AuthenticationSettings } from "./types.js";

export function loginComplete(resources: AuthenticationSettings["resources"], ready: readonly JsonObject[]): boolean {
  return ready.every((entry) => entry.ready === true || resources[String(entry.resource)]?.optional === true);
}
