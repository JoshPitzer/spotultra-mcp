import { catalogConfig } from "../catalog/config.js";
import { scopeKinds } from "../catalog/permissions.js";
import type { GrantedScopes, OperationEntry } from "../ports/index.js";
import { addressValues } from "../shared/addresses.js";
import { interleave } from "../shared/interleave.js";
import { isObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import type { DelegatedScopes, ScopeCondition, ScopeGroup } from "../shared/permissions.js";
import { executionConfig } from "./config.js";

const settings = executionConfig.service_errors.required_scopes;
const permissionCode = pattern(settings.permission_code);
const placeholder = catalogConfig.permissions.item_placeholder;
const itemName = pattern(catalogConfig.permissions.item_name);
type Inputs = Readonly<Record<string, unknown>>;

function applies(when: ScopeCondition | undefined, values?: Inputs): boolean | undefined {
  if (!when) return true;
  if (!values || "context" in when) return undefined;
  const supplied = Object.hasOwn(values, when.input) ? [values[when.input]] : addressValues(values, when.input);
  if ("equals" in when) return supplied.some(value => value === when.equals);
  if ("nonempty" in when) return supplied.some(value => Array.isArray(value) && value.length > 0);
  return supplied.some(value => value !== undefined && value !== null);
}

function activeGroups(groups: readonly ScopeGroup[], values?: Inputs): ScopeGroup[] {
  return groups.flatMap(group => {
    const active = applies(group.when, values);
    if (active === false) return [];
    const type = group.item_type_from && values?.[group.item_type_from];
    const any_of = typeof type === "string" && itemName.test(type) ? group.any_of.map(name => name.replace(placeholder, type)) : group.any_of;
    return [{ any_of, ...(active === undefined && group.when ? { when: group.when } : {}) }];
  });
}

function grants(scopes: readonly string[]): Set<string> {
  return new Set(scopes.map(scope => scope.slice(scope.lastIndexOf(settings.scope_separator) + 1).toLowerCase()));
}

function assess(groups: readonly ScopeGroup[], held: ReadonlySet<string>) {
  const missing: (readonly string[])[] = [];
  let conditional = false;
  for (const group of groups) {
    if (group.any_of.some(scope => held.has(scope.toLowerCase()) && !scope.includes(placeholder))) continue;
    if (group.when || group.any_of.some(scope => scope.includes(placeholder))) conditional = true;
    else missing.push(group.any_of);
  }
  return { missing, met: missing.length ? false : conditional ? null : true };
}

export function satisfiesScopes(requirements: DelegatedScopes | undefined, granted: readonly string[]): boolean {
  if (requirements?.kind === scopeKinds.none) return true;
  if (requirements?.kind !== scopeKinds.required) return false;
  return assess(activeGroups(requirements.all_of), grants(granted)).met === true;
}

export function requiredScopes(entry: OperationEntry, status: number, values: Inputs): Readonly<Record<string, unknown>> {
  if (!settings.statuses.includes(status)) return {};
  const requirements = entry.delegated_scopes;
  if (requirements?.kind === scopeKinds.inherited) return { scope_requirements: requirements, scope_hint: settings.inherited };
  if (requirements?.kind !== scopeKinds.required) return {};
  const all_of = activeGroups(requirements.all_of, values);
  if (!all_of.length) return {};
  const scopes = all_of.flatMap(group => group.when ? [] : group.any_of.filter(name => !name.includes(placeholder)));
  return { required_scopes: [...new Set(scopes)], scope_requirements: { kind: requirements.kind, all_of }, scope_hint: settings.hint };
}

export function scopeAdvice(details: Readonly<Record<string, unknown>>, granted: GrantedScopes | undefined): Readonly<Record<string, unknown>> {
  const required = details.required_scopes;
  if (!Array.isArray(required) || !required.every((scope): scope is string => typeof scope === "string")) return {};
  const reason = typeof details.error_code === "string" || typeof details.error_code === "number" ? String(details.error_code) : undefined;
  const other = reason !== undefined && !permissionCode.test(reason) ? interleave(settings.other_reason, [reason]) : undefined;
  if (granted === undefined) return { scope_hint: other ?? settings.hint + settings.unchecked };
  if (granted === "unnamed") return { scope_hint: other ?? interleave(settings.unnamed, [reason ?? settings.no_code]) };
  const held = grants(granted);
  const granted_scopes = required.filter(scope => held.has(scope.toLowerCase()));
  const not_granted = required.filter(scope => !held.has(scope.toLowerCase()));
  const groups = details.scope_requirements;
  if (isObject(groups) && groups.kind === scopeKinds.required && Array.isArray(groups.all_of)) {
    const { met, missing } = assess(groups.all_of as unknown as ScopeGroup[], held);
    if (met === true) return { scope_requirements_met: met, scope_hint: other === undefined ? settings.satisfied : interleave(settings.other_reason_met, [reason!]) };
    const scope_hint = other ?? (met === null ? settings.unresolved : settings.missing_groups);
    return { granted_scopes, not_granted, scope_requirements_met: met, missing_scope_groups: missing, scope_hint };
  }
  const code = reason ?? settings.no_code;
  const scope_hint = other !== undefined && not_granted.length > 0 ? other : granted_scopes.length === 0 ? settings.hint
    : not_granted.length === 0 ? interleave(settings.all_granted, [code])
      : interleave(settings.some_granted, [granted_scopes.join(settings.list_separator), not_granted.join(settings.list_separator), code]);
  return { granted_scopes, not_granted, scope_hint };
}

export function withScopeAdvice(details: Readonly<Record<string, unknown>>, granted: GrantedScopes | undefined): Readonly<Record<string, unknown>> {
  const advice = scopeAdvice(details, granted);
  if (advice.scope_requirements_met !== true) return { ...details, ...advice };
  const { required_scopes: _required, scope_requirements: _requirements, ...rest } = details;
  return { ...rest, ...advice };
}
