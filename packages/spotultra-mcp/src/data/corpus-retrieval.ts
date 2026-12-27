import type { CorpusSettings } from "../configuration/types.js";
import { classifyNpmFailure, CorpusRefusal, CorpusRetrievalFailure, NpmFailure } from "./corpus-errors.js";
import type { CorpusPackage, CorpusRetrieval, CorpusRetrievalCode } from "./corpus-types.js";

export function createCorpusRetrieval(source: CorpusPackage): CorpusRetrieval {
  async function reporting<T>(settings: CorpusSettings, code: CorpusRetrievalCode, values: Readonly<Record<string, string>>, pending: Promise<T>): Promise<T> {
    try { return await pending; }
    catch (error) {
      if (!(error instanceof NpmFailure)) throw error;
      throw new CorpusRetrievalFailure(code, values, error, {}, classifyNpmFailure(settings, error));
    }
  }

  return {
    async resolve(settings, code, values, requested) {
      const version = await reporting(settings, code, values, source.resolve(requested));
      if (version === undefined) throw new CorpusRefusal("version_unknown", { ...values, requested });
      return version;
    },
    download: (settings, code, values, version, directory) => reporting(settings, code, values, source.download(version, directory)),
  };
}
