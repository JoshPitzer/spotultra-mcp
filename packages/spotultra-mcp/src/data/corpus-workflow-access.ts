import { stat } from "node:fs/promises";
import type { CorpusSettings } from "../configuration/types.js";
import { classifyGitFailure, CorpusRefusal, CorpusRetrievalFailure, GitFailure, GitUnavailable } from "./corpus-errors.js";
import type { CorpusInspector, CorpusRef, CorpusRepository, CorpusValues as Values } from "./corpus-types.js";

class ContentUnreadable extends Error {}

export async function present(path: string): Promise<boolean> {
  return stat(path).then((status) => status.isDirectory(), () => false);
}

export function createCorpusWorkflowAccess(repositoryAccess: CorpusRepository) {
  async function checkout(inspector: CorpusInspector, directory: string, commit: string): Promise<void> {
    await repositoryAccess.checkout(directory, commit);
    let paths: readonly string[];
    try { paths = await inspector.content(directory); }
    catch (error) { throw new ContentUnreadable(error instanceof Error ? error.message : String(error)); }
    await repositoryAccess.sparse(directory, paths);
  }

  async function usable(inspector: CorpusInspector, directory: string, commit: string): Promise<string | undefined> {
    try { await checkout(inspector, directory, commit); }
    catch (error) {
      if (error instanceof ContentUnreadable) return error.message;
      throw error;
    }
    const inspection = await inspector.inspect(directory);
    return inspection.valid ? undefined : inspection.problem ?? "";
  }

  async function resolveRef(directory: string, values: Values, ref: string | undefined): Promise<CorpusRef> {
    const resolved = await repositoryAccess.resolveRef(directory, ref);
    if (!resolved.found) throw new CorpusRefusal("ref_unknown", { ...values, ref: resolved.label });
    return resolved.reference;
  }

  function retrieval(code: "retrieve_failed" | "fetch_failed" | "check_failed", values: Values, error: unknown, settings: CorpusSettings): CorpusRetrievalFailure {
    if (error instanceof GitUnavailable || !(error instanceof GitFailure)) throw error;
    return new CorpusRetrievalFailure(code, values, error, {}, classifyGitFailure(settings, error.output, error.timed_out));
  }

  return { checkout, usable, resolveRef, retrieval };
}

export type CorpusWorkflowAccess = ReturnType<typeof createCorpusWorkflowAccess>;
