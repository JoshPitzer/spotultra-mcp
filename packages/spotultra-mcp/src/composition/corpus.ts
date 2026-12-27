import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { corpusChange, corpusRevision, inspectCorpus } from "@spotultra/server-api-operations";
import { configurationConfig } from "../configuration/config.js";
import type { CorpusInspector } from "../data/corpus.js";

const encoding = configurationConfig.files.text_encoding as BufferEncoding;

export const corpusInspector: CorpusInspector = Object.freeze({
  inspect: inspectCorpus,
  revision: (root: string) => corpusRevision((path) => readFile(join(root, path), encoding)),
  change: corpusChange,
});
