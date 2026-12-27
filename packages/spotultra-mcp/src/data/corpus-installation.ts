import type { CorpusSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { CorpusRefusal } from "./corpus-errors.js";
import { corpusFiles } from "./corpus-files.js";
import { promoteCorpus } from "./corpus-promote.js";
import { withStaging } from "./corpus-staging.js";
import type { CorpusInspector, CorpusRecords, CorpusResult, CorpusRetrieval, CorpusValues as Values } from "./corpus-types.js";

const { stages } = dataConfig.corpus;

interface CorpusInstallationInput {
  readonly settings: CorpusSettings;
  readonly inspector: CorpusInspector;
  readonly requested: string;
}

export function createCorpusInstallation(retrieval: CorpusRetrieval, records: CorpusRecords) {
  return async function install({ settings, inspector, requested }: CorpusInstallationInput, target: string, base: Values): Promise<CorpusResult> {
    const version = await retrieval.resolve(settings, "retrieve_failed", base, requested);
    const checked = new Date().toISOString();
    return withStaging(settings, target, async (staging) => {
      const content = await retrieval.download(settings, "retrieve_failed", base, version, staging.path);
      staging.enter(stages.validate);
      const inspection = await inspector.inspect(content);
      if (!inspection.valid) throw new CorpusRefusal("invalid", { ...base, version, reason: inspection.problem ?? "" });
      const revision = await inspector.revision(content);
      await records.write(content, { requested, checked, available: version, files: await corpusFiles(content) });
      staging.enter(stages.promote);
      await promoteCorpus(content, target);
      return { kind: "installed", version, operations: revision.operations.length };
    });
  };
}
