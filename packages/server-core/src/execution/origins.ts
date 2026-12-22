import type { ProviderPolicy } from "../ports/index.js";
import { pattern } from "../shared/pattern.js";

export function admitsOrigin(policy: ProviderPolicy, origin: string): boolean {
  return policy.origins.includes(origin) || policy.origin_patterns?.some((entry) => pattern(entry).test(origin)) === true;
}
