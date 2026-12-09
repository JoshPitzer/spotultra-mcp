import { corpusChange, corpusContent, corpusIndexFile, corpusRevision, inspectCorpus } from "@spotultra/server-api-operations";
import type { CorpusInspector } from "../data/corpus.js";

export const corpusInspector: CorpusInspector = Object.freeze({ index_file: corpusIndexFile(), content: corpusContent, inspect: inspectCorpus, revision: corpusRevision, change: corpusChange });
