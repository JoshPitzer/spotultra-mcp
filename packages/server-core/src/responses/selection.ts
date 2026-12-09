import { INDEX_OPEN, MEMBER_SEPARATOR, RESPONSE_PREFIX, RESPONSE_ROOT } from "../shared/addresses.js";

export function branchNeeded(prefix: string, selected: ReadonlySet<string>): boolean {
  for (const path of selected) {
    if (
      path === prefix ||
      path.startsWith(`${prefix}${MEMBER_SEPARATOR}`) ||
      path.startsWith(`${prefix}${INDEX_OPEN}`) ||
      prefix.startsWith(`${path}${MEMBER_SEPARATOR}`) ||
      prefix.startsWith(`${path}${INDEX_OPEN}`) ||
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
      path === prefix ||
      prefix.startsWith(`${path}${MEMBER_SEPARATOR}`) ||
      prefix.startsWith(`${path}${INDEX_OPEN}`) ||
      path.startsWith(`${prefix}${MEMBER_SEPARATOR}`) ||
      path.startsWith(`${prefix}${INDEX_OPEN}`) ||
      path === RESPONSE_ROOT
    ) {
      return true;
    }
  }
  return false;
}
