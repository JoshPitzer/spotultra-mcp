import { corpusChange, corpusContent, corpusIndexFile, corpusRevision, inspectCorpus } from "@spotultra/server-api-operations";
import type { RuntimeSettings } from "../configuration/types.js";
import type { CorpusInspector } from "../data/corpus.js";

export function gatewayCorpusPaths(settings: Pick<RuntimeSettings, "server_directory" | "instructions_files">): readonly string[] {
  return [...new Set([...settings.server_directory.corpus, ...Object.values(settings.instructions_files.corpus)])];
}

export function corpusInspector(settings: Pick<RuntimeSettings, "server_directory" | "instructions_files">): CorpusInspector {
  const own = gatewayCorpusPaths(settings);
  return Object.freeze({ index_file: corpusIndexFile(), content: async (root: string) => [...new Set([...await corpusContent(root), ...own])], inspect: inspectCorpus, revision: corpusRevision, change: corpusChange });
}
