import { isPlainJsonArray, isPlainJsonObject } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { indexPath, memberPath } from "../shared/addresses.js";
import { isCanonicalBase64 } from "./binary.js";
import { requestsConfig } from "./config.js";
import { dotted } from "./json.js";
import { validateUnknownMembers } from "./structure.js";
import type { RequestLimits, RequestViolation, ResolvedDescriptor, StandIn } from "./types.js";

const { names: formats, patterns: sharedFormatPatterns, int32 } = shared.formats;
const formatPatterns = requestsConfig.formats.patterns;
const { codes, bounds } = requestsConfig.violations;
const uuidText = pattern(shared.patterns.uuid);
const dateText = pattern(sharedFormatPatterns.date);
const dateTimeText = pattern(sharedFormatPatterns.date_time);
const httpDateText = pattern(formatPatterns.http_date);
const uriForbidden = pattern(formatPatterns.uri_forbidden);
const memberTypes = shared.contract.member_types;

function formatMatches(value: string, format: string): boolean {
  if (format === formats.uuid) return uuidText.test(value);
  if (format === formats.date) return dateText.test(value) && Number.isFinite(Date.parse(value));
  if (format === formats.date_time) return dateTimeText.test(value) && Number.isFinite(Date.parse(value));
  if (format === formats.http_date) return httpDateText.test(value) && Number.isFinite(Date.parse(value));
  if (format === formats.byte) return isCanonicalBase64(value);
  if (format === formats.uri) {
    try { return new URL(value).href.length > 0 && !uriForbidden.test(value); } catch { return false; }
  }
  return true;
}

export function formatHolds(value: unknown, format: string): boolean {
  if (typeof value === "string") return formatMatches(value, format);
  if (typeof value === "number" && format === formats.int32) return Number.isInteger(value) && value >= int32.minimum && value <= int32.maximum;
  return true;
}

export function validateValue(value: unknown, descriptor: ResolvedDescriptor, key: string, path: string, violations: RequestViolation[], limits: RequestLimits, standIns?: ReadonlyMap<string, StandIn>): void {
  if (value === null && descriptor.nullable === true) return;
  if (descriptor.type === memberTypes.dynamic_scalar || descriptor.type === memberTypes.discriminated_scalar) {
    if (!(value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value))) violations.push({ key, path, code: codes.wrong_type });
    return;
  }
  const matches = descriptor.type === memberTypes.string ? typeof value === "string"
    : descriptor.type === memberTypes.integer ? typeof value === "number" && Number.isSafeInteger(value)
    : descriptor.type === memberTypes.number ? typeof value === "number" && Number.isFinite(value)
    : descriptor.type === memberTypes.boolean ? typeof value === "boolean"
    : descriptor.type === memberTypes.array ? isPlainJsonArray(value, limits.max_value_nodes)
    : descriptor.type === memberTypes.binary ? typeof value === "string"
    : isPlainJsonObject(value);
  if (!matches) { violations.push({ key, path, code: codes.wrong_type }); return; }
  const standIn = typeof value === "string" ? standIns?.get(value) : undefined;
  const tied = (entries: readonly unknown[]): boolean => standIn !== undefined && entries.some((entry) => typeof entry === "string" && entry.length === standIn.characters);
  if (descriptor.permitted_values && descriptor.values_closed !== false && !descriptor.permitted_values.some((entry) => entry === value)) violations.push({ key, path, code: tied(descriptor.permitted_values) ? codes.spooled_unchecked : codes.value_not_permitted });
  if (descriptor.not_values !== undefined && tied(descriptor.not_values)) violations.push({ key, path, code: codes.spooled_unchecked, bound: bounds.not_values });
  else if (descriptor.not_values?.some((entry) => entry === value)) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.not_values });
  if (typeof value === "string") {
    const length = standIn?.characters ?? value.length;
    if (descriptor.min_length !== undefined && length < descriptor.min_length) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.min_length });
    if (descriptor.max_length !== undefined && length > descriptor.max_length) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.max_length });
    if (standIn !== undefined) {
      if (descriptor.pattern !== undefined) violations.push({ key, path, code: codes.spooled_unchecked, bound: bounds.pattern });
      if (descriptor.format === formats.byte && !standIn.canonical_base64) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.format });
      else if (descriptor.format && descriptor.format !== formats.byte) violations.push({ key, path, code: codes.spooled_unchecked, bound: bounds.format });
    } else if (descriptor.pattern !== undefined) {
      try { if (!new RegExp(descriptor.pattern, requestsConfig.formats.contract_pattern_flags).test(value)) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.pattern }); }
      catch { violations.push({ key, path, code: codes.malformed_value }); }
    }
    if (standIn === undefined && descriptor.format && !formatMatches(value, descriptor.format)) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.format });
  }
  if (typeof value === "number") {
    if (descriptor.minimum !== undefined && (descriptor.exclusive_minimum ? value <= descriptor.minimum : value < descriptor.minimum)) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.minimum });
    if (descriptor.maximum !== undefined && (descriptor.exclusive_maximum ? value >= descriptor.maximum : value > descriptor.maximum)) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.maximum });
    if (descriptor.format === formats.int32 && (value < int32.minimum || value > int32.maximum || !Number.isInteger(value))) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.format });
  }
  if (Array.isArray(value)) {
    if (descriptor.min_items !== undefined && value.length < descriptor.min_items) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.min_items });
    if (descriptor.max_items !== undefined && value.length > descriptor.max_items) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.max_items });
    if (descriptor.items) for (const [index, entry] of value.entries()) validateValue(entry, descriptor.items, key, indexPath(path, index), violations, limits, standIns);
  }
  if (isPlainJsonObject(value) && descriptor.members) {
    for (const member of descriptor.members) {
      const found = dotted(value, member.name);
      if (member.required && !found.present) violations.push({ key, path: memberPath(path, member.name), code: codes.missing_required });
      else if (found.present) validateValue(found.value, member, key, memberPath(path, member.name), violations, limits, standIns);
    }
    validateUnknownMembers(value, descriptor.members, key, path, violations);
  }
}
