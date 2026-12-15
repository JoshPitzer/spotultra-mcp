import { readFileSync } from "node:fs";
import { join } from "node:path";
import { corpusRoot } from "./corpus.mjs";

export const bindings = JSON.parse(readFileSync(join(corpusRoot, "cli-operation-bindings.json"), "utf8"));
export const { operations } = bindings;
