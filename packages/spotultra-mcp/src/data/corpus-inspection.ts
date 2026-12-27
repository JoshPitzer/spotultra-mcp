import type { ApplicationConfiguration } from "../configuration/types.js";
import type { CorpusInspector, CorpusInstallation, CorpusRecords, CorpusStatusSnapshot } from "./corpus-types.js";
import { isDirectory as present } from "./directory.js";

export function createCorpusInspection(records: CorpusRecords) {
  async function installation(root: string): Promise<CorpusInstallation> {
    const [record, version] = await Promise.all([records.read(root), records.version(root)]);
    if (record === undefined || version === undefined) return { kind: "unmanaged" };
    return { kind: "managed", version, requested: record.requested, checked: record.checked, available: record.available };
  }

  async function status(configuration: ApplicationConfiguration, inspector: CorpusInspector): Promise<CorpusStatusSnapshot> {
    const root = configuration.corpus_root;
    if (root === undefined || !await present(root)) return { present: false };
    const inspection = await inspector.inspect(root);
    return { present: true, inspection, installation: configuration.corpus_source === "installed" ? await installation(root) : { kind: "unmanaged" } };
  }

  async function version(configuration: ApplicationConfiguration): Promise<string | null> {
    if (configuration.corpus_root === undefined || configuration.corpus_source !== "installed") return null;
    return await records.version(configuration.corpus_root) ?? null;
  }

  async function available(configuration: ApplicationConfiguration): Promise<boolean> {
    return configuration.corpus_root !== undefined && present(configuration.corpus_root);
  }

  return { status, version, available };
}
