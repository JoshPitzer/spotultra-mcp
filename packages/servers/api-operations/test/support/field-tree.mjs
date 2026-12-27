import { refusalFacts } from "./refusals.mjs";

export function treePaths(tree, parent = "") {
  return tree.flatMap((entry) => typeof entry === "string" ? [parent + entry] : Object.entries(entry).flatMap(([name, nested]) => treePaths(nested, `${parent}${name}.`)));
}

export function offeredNames(error) {
  return treePaths(refusalFacts(error).members);
}
