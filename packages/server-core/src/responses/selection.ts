import { RESPONSE_PREFIX, RESPONSE_ROOT, addressesOverlap } from "../shared/addresses.js";

export function branchNeeded(prefix: string, selected: ReadonlySet<string>): boolean {
  for (const path of selected) {
    if (
      addressesOverlap(path, prefix) ||
      (path === RESPONSE_ROOT && prefix.startsWith(RESPONSE_PREFIX))
    ) {
      return true;
    }
  }
  return false;
}

export function credentialWithheld(prefix: string, withheld: ReadonlySet<string>): boolean {
  for (const path of withheld) {
    if (
      addressesOverlap(path, prefix) ||
      path === RESPONSE_ROOT
    ) {
      return true;
    }
  }
  return false;
}
