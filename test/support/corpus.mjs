import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import settings from "./corpus.json" with { type: "json" };

export const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, import.meta.url));

export function requireCorpus() {
  if (!existsSync(join(corpusRoot, "index.json"))) throw new Error(settings.missing.replace("{path}", corpusRoot).replace("{variable}", settings.corpus_environment_variable));
}

export function readCorpusJson(...names) {
  return JSON.parse(readFileSync(join(corpusRoot, ...names), "utf8"));
}
