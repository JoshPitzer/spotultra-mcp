import type { OperationEntry, OperationExecutorInput } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";

const settings = executionConfig.service_errors.required_scopes;
const line = pattern(settings.line);
const contractDocument = shared.corpus.documents.contract;

export async function requiredScopes(input: OperationExecutorInput, entry: OperationEntry, status: number): Promise<Readonly<Record<string, unknown>>> {
  if (!settings.statuses.includes(status) || !entry.contract_path.endsWith(contractDocument)) return {};
  const evidence = entry.contract_path.slice(0, entry.contract_path.length - contractDocument.length) + shared.corpus.documents.evidence;
  let text: string;
  try { text = await input.catalog.readText(evidence, settings.evidence_max_bytes); }
  catch { return {}; }
  const statement = text.split(settings.line_break).map((entry) => entry.split(settings.source_marker)[0]!).find((entry) => line.test(entry));
  const scopes = [...new Set(statement?.match(pattern(settings.scope)) ?? [])];
  return scopes.length ? { required_scopes: scopes, scope_hint: settings.hint } : {};
}
