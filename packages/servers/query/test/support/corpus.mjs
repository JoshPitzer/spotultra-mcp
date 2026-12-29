import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadOperationCorpus } from "@spotultra/server-core";
import { corpusRoot, requireCorpus } from "../../../../../test/support/corpus.mjs";

export { corpusRoot };
requireCorpus();

export const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
export const bindings = JSON.parse(readFileSync(join(corpusRoot, "servers/microsoft/query-languages.json"), "utf8"));
export const formats = Object.fromEntries(Object.entries(bindings.languages).map(([name, language]) => [name, language.routes.map((route) => route.result)]));
