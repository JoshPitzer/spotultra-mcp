import { MEMBER_SEPARATOR, RESPONSE_PREFIX } from "./addresses.js";
import { shared } from "./config.js";
import type { JsonObject, JsonValue } from "./json.js";

interface Branch {
  readonly fields: Set<string>;
  readonly branches: Map<string, Branch>;
}

function emptyBranch(): Branch {
  return { fields: new Set(), branches: new Map() };
}

function branchAt(root: Branch, parents: readonly string[]): Branch {
  return parents.reduce((branch, name) => {
    const next = branch.branches.get(name) ?? emptyBranch();
    branch.branches.set(name, next);
    return next;
  }, root);
}

function listed({ fields, branches }: Branch): JsonValue[] {
  const nested = Object.fromEntries([...branches].map(([name, branch]) => [name, listed(branch)]));
  return [...fields, ...(branches.size === 0 ? [] : [nested])];
}

export function fieldTree(paths: readonly string[], prefix = ""): JsonValue[] {
  const root = emptyBranch();
  for (const path of paths) {
    const parts = (path.startsWith(prefix) ? path.slice(prefix.length) : path).split(MEMBER_SEPARATOR);
    branchAt(root, parts.slice(0, -1)).fields.add(parts.at(-1)!);
  }
  return listed(root);
}

export function returnedFields(paths: readonly string[]): JsonObject {
  return paths.length === 0 ? {} : { [shared.replies.returns]: fieldTree(paths, RESPONSE_PREFIX) };
}
