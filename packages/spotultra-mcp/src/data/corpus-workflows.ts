import { join } from "node:path";
import { CorpusRefusal } from "./corpus-errors.js";
import { createCorpusInstallation } from "./corpus-installation.js";
import { createCorpusMaintenance } from "./corpus-maintenance.js";
import { createCorpusInspection } from "./corpus-inspection.js";
import type { CorpusOutcome, CorpusRepository, CorpusSetupInput, CorpusValues as Values } from "./corpus-types.js";
import { createCorpusWorkflowAccess } from "./corpus-workflow-access.js";
import { isDirectory as present } from "./directory.js";

export function createCorpusWorkflows(repositoryAccess: CorpusRepository) {
  const access = createCorpusWorkflowAccess(repositoryAccess);
  const install = createCorpusInstallation(repositoryAccess, access);
  const maintenance = createCorpusMaintenance(repositoryAccess, access);
  const { status, commit, available } = createCorpusInspection(repositoryAccess);

  async function setupCorpus(input: CorpusSetupInput, base: Values): Promise<CorpusOutcome> {
    const target = join(input.data_root, input.directory);
    if (repositoryAccess.unsafe(input.repository) || repositoryAccess.unsafe(input.ref)) throw new CorpusRefusal("ref_unknown", { ...base, repository: input.repository ?? "", ref: input.ref ?? "" });
    if (await present(target)) {
      if (!input.update) {
        const inspection = await input.inspector.inspect(target);
        if (!inspection.valid) throw new CorpusRefusal("existing_invalid", { ...base, reason: inspection.problem ?? "" });
        return { result: { kind: "left_alone", path: target } };
      }
      return { path: target, result: await maintenance.updateCheckout(input, target, base) };
    }
    if (input.repository === undefined) return { result: { kind: "not_configured", path: target } };
    return { path: target, result: await install(input, target, input.repository, base) };
  }

  return { check: maintenance.check, update: maintenance.update, setup: setupCorpus, status, commit, available };
}
