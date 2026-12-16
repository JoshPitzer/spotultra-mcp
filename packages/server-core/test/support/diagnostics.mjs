import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadServiceDiagnostics } from "../../dist/src/assembly/diagnostics.js";

const options = new URL("./settings.json", import.meta.url);
const settings = JSON.parse(await readFile(options, "utf8"));
const root = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, options));
export const diagnostics = await loadServiceDiagnostics(path => readFile(join(root, path), "utf8"));
