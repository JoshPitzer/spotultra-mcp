import type { OperationCorpus } from "@spotultra/server-core";
import type { CheckedOperations } from "./bindings.js";
import { loadAbsencePolicy } from "./absence-policy.js";
import { loadDeployPolicy } from "./deploy-policy.js";
import { loadDiagnosticPolicy } from "./diagnostic-policy.js";
import { loadItemDiagnostics } from "./item-diagnostics.js";
import { loadQueryPolicy } from "./query-policy.js";
import { loadResponsePolicy } from "./response-policy.js";
import { loadSchedulePolicy } from "./schedule-policy.js";
import { loadShortcutPolicy } from "./shortcut-policy.js";

export interface CliPolicies {
  readonly absence: Awaited<ReturnType<typeof loadAbsencePolicy>>;
  readonly deploy: Awaited<ReturnType<typeof loadDeployPolicy>>;
  readonly diagnostics: Awaited<ReturnType<typeof loadDiagnosticPolicy>>;
  readonly itemDiagnostics: Awaited<ReturnType<typeof loadItemDiagnostics>>;
  readonly queries: Awaited<ReturnType<typeof loadQueryPolicy>>;
  readonly responses: Awaited<ReturnType<typeof loadResponsePolicy>>;
  readonly schedule: Awaited<ReturnType<typeof loadSchedulePolicy>>;
  readonly shortcut: ReturnType<typeof loadShortcutPolicy>;
}

export async function loadCliPolicies(corpus: OperationCorpus, checked: CheckedOperations): Promise<CliPolicies> {
  const [absence, deploy, diagnostics, itemDiagnostics, queries, responses, schedule, shortcut] = await Promise.all([
    loadAbsencePolicy(corpus, checked),
    loadDeployPolicy(corpus, checked),
    loadDiagnosticPolicy(corpus, checked),
    loadItemDiagnostics(corpus, checked),
    loadQueryPolicy(corpus, checked),
    loadResponsePolicy(corpus, checked),
    loadSchedulePolicy(corpus, checked),
    loadShortcutPolicy(checked),
  ]);
  return Object.freeze({ absence, deploy, diagnostics, itemDiagnostics, queries, responses, schedule, shortcut });
}
