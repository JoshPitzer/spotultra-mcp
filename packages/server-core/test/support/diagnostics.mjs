import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { corpusRoot } from "../../../../test/support/corpus.mjs";
import { loadServiceDiagnostics } from "../../dist/src/assembly/diagnostics.js";

export const diagnostics = await loadServiceDiagnostics(path => readFile(join(corpusRoot, path), "utf8"));
