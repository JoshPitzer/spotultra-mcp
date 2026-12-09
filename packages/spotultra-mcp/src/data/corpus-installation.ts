import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { dataConfig } from "./config.js";
import { CorpusRefusal, filesystemFailure } from "./corpus-errors.js";
import { promoteCorpus } from "./corpus-promote.js";
import type { CorpusRepository, CorpusResult, CorpusSetupInput, CorpusValues as Values } from "./corpus-types.js";
import type { CorpusWorkflowAccess } from "./corpus-workflow-access.js";

const corpusCodes = dataConfig.corpus;

export function createCorpusInstallation(repositoryAccess: CorpusRepository, access: CorpusWorkflowAccess) {
  const { resolveRef, retrieval, usable } = access;

  async function install(input: CorpusSetupInput, target: string, repository: string, base: Values): Promise<CorpusResult> {
    const { settings, inspector } = input;
    const values = { ...base, repository };
    const staging = join(input.data_root, settings.staging_prefix + randomBytes(settings.staging_bytes).toString(settings.staging_encoding as BufferEncoding));
    const paths = { staging_path: staging, target_path: target };
    let stage = corpusCodes.stages.clone;
    let result: CorpusResult | undefined;
    let primary: unknown;
    try {
      try { await repositoryAccess.clone(repository, staging); }
      catch (error) { throw retrieval("retrieve_failed", values, error, settings); }
      if (!await repositoryAccess.hasRefs(staging)) throw new CorpusRefusal("empty", values);
      stage = corpusCodes.stages.validate;
      await repositoryAccess.sparse(staging, [inspector.index_file]);
      const { label, commit } = await resolveRef(staging, values, input.ref);
      const revision = await inspector.revision(repositoryAccess.readerAt(staging, commit));
      const problem = await usable(inspector, staging, commit);
      if (problem !== undefined) throw new CorpusRefusal("invalid", { ...values, commit, reason: problem });
      await repositoryAccess.storeRef(staging, label);
      await repositoryAccess.recordCheck(staging);
      stage = corpusCodes.stages.promote;
      await promoteCorpus(staging, target);
      result = {
        kind: "installed", repository, ref: label, commit, operations: revision.operations.length,
      };
    } catch (error) {
      primary = filesystemFailure(error, stage, paths) ?? error;
    }
    try { await rm(staging, { recursive: true, force: true }); }
    catch (error) {
      const cleanup = filesystemFailure(error, corpusCodes.stages.cleanup, paths);
      if (primary === undefined) primary = cleanup ?? error;
      else if (primary instanceof CorpusRefusal && cleanup !== undefined) {
        primary = primary.withDetails({ ...primary.details, cleanup_error: cleanup.details });
      }
    }
    if (primary !== undefined) throw primary;
    return result!;
  }

  return install;
}
