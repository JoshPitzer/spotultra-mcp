import type { OperationEntry, OperationExecutorInput } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";

const settings = executionConfig.service_errors.required_scopes;
const line = pattern(settings.line);
const permissionCode = pattern(settings.permission_code);
const contractDocument = shared.corpus.documents.contract;

export async function documentedScopes(readText: OperationExecutorInput["catalog"]["readText"], contractPath: string): Promise<readonly string[]> {
  if (!contractPath.endsWith(contractDocument)) return [];
  const evidence = contractPath.slice(0, contractPath.length - contractDocument.length) + shared.corpus.documents.evidence;
  let text: string;
  try { text = await readText(evidence, settings.evidence_max_bytes); }
  catch { return []; }
  const statement = text.split(settings.line_break).map((entry) => entry.split(settings.source_marker)[0]!).find((entry) => line.test(entry));
  return [...new Set(statement?.match(pattern(settings.scope)) ?? [])];
}

export function holdsAny(documented: readonly string[], granted: readonly string[]): boolean {
  const held = new Set(granted.map((scope) => scope.slice(scope.lastIndexOf(settings.scope_separator) + 1).toLowerCase()));
  return documented.length === 0 || documented.some((scope) => held.has(scope.toLowerCase()));
}

export async function requiredScopes(input: OperationExecutorInput, entry: OperationEntry, status: number): Promise<Readonly<Record<string, unknown>>> {
  if (!settings.statuses.includes(status)) return {};
  const scopes = await documentedScopes(input.catalog.readText, entry.contract_path);
  return scopes.length ? { required_scopes: scopes, scope_hint: settings.hint } : {};
}

function interleave(parts: readonly string[], values: readonly string[]): string {
  return parts.map((part, index) => index < values.length ? part + values[index] : part).join("");
}

export function scopeAdvice(details: Readonly<Record<string, unknown>>, granted: readonly string[] | undefined): Readonly<Record<string, unknown>> {
  const required = details.required_scopes;
  if (!Array.isArray(required) || !required.every((scope): scope is string => typeof scope === "string")) return {};
  const reason = typeof details.error_code === "string" || typeof details.error_code === "number" ? String(details.error_code) : undefined;
  const other = reason !== undefined && !permissionCode.test(reason) ? interleave(settings.other_reason, [reason]) : undefined;
  if (granted === undefined) return { scope_hint: other ?? settings.hint + settings.unchecked };
  const held = new Set(granted.map((scope) => scope.slice(scope.lastIndexOf(settings.scope_separator) + 1).toLowerCase()));
  const granted_scopes = required.filter((scope) => held.has(scope.toLowerCase()));
  const not_granted = required.filter((scope) => !held.has(scope.toLowerCase()));
  const code = typeof details.error_code === "string" || typeof details.error_code === "number" ? String(details.error_code) : settings.no_code;
  const scope_hint = other !== undefined && not_granted.length > 0 ? other : granted_scopes.length === 0 ? settings.hint
    : not_granted.length === 0 ? interleave(settings.all_granted, [code])
      : interleave(settings.some_granted, [granted_scopes.join(settings.list_separator), not_granted.join(settings.list_separator), code]);
  return { granted_scopes, not_granted, scope_hint };
}
