import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadOperationCorpus } from "@spotultra/server-core";

const options = new URL("./settings.json", import.meta.url);
const settings = JSON.parse(readFileSync(options, "utf8"));

export const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, options));
if (!existsSync(join(corpusRoot, "index.json"))) throw new Error(settings.missing.replace("{path}", corpusRoot).replace("{variable}", settings.corpus_environment_variable));

export const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
export const bindings = JSON.parse(readFileSync(join(corpusRoot, "servers/microsoft/query-languages.json"), "utf8"));
export const formats = Object.fromEntries(Object.entries(bindings.languages).map(([name, language]) => [name, language.routes.map((route) => route.result)]));
