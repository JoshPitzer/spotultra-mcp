import type { ApplicationConfiguration } from "../configuration/types.js";
import type { CorpusInspector, CorpusRepository, CorpusStatusSnapshot } from "./corpus-types.js";
import { isDirectory as present } from "./directory.js";

export function createCorpusInspection(repositoryAccess: CorpusRepository) {
  async function status(configuration: ApplicationConfiguration, inspector: CorpusInspector): Promise<CorpusStatusSnapshot> {
    const root = configuration.corpus_root;
    if (root === undefined || !await present(root)) return { present: false };
    const inspection = await inspector.inspect(root);
    const repository = configuration.corpus_source === "installed" ? await repositoryAccess.installedDetails(root) : { kind: "unmanaged" as const };
    return { present: true, inspection, repository };
  }

  async function commit(configuration: ApplicationConfiguration): Promise<string | null> {
    if (configuration.corpus_root === undefined || configuration.corpus_source !== "installed" || !await present(configuration.corpus_root)) return null;
    return repositoryAccess.commit(configuration.corpus_root).catch(() => null);
  }

  async function available(configuration: ApplicationConfiguration): Promise<boolean> {
    return configuration.corpus_root !== undefined && present(configuration.corpus_root);
  }

  return { status, commit, available };
}
