import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBindings } from "../../dist/src/operations/mapping.js";
import { contractOf, corpusRoot } from "./corpus.mjs";

export const bindingFile = "cli/exchange/operations.yaml";
export const bindingText = readFileSync(join(corpusRoot, bindingFile), "utf8");
export const bindings = parseBindings(bindingText);

function operation(id, slots) {
  const { operation: name, path } = contractOf(id);
  return { id, name, path, slots };
}

export const operations = Object.fromEntries(Object.entries(bindings).map(([role, { workspace, personal, slots = {} }]) => {
  const row = { workspace: operation(workspace, slots) };
  if (personal) {
    const { workspace: _workspace, ...remaining } = slots;
    row.personal = operation(personal, remaining);
  }
  return [role, row];
}));
