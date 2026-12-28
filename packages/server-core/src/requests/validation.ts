import { isPlainJsonArray, isPlainJsonObject } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { pattern } from "../shared/pattern.js";
import { indexPath, memberPath } from "../shared/addresses.js";
import { isCanonicalBase64 } from "./binary.js";
import { requestsConfig } from "./config.js";
import { dotted } from "./json.js";
import { violationOf } from "./refusal.js";
import { validateUnknownMembers } from "./structure.js";
import type { CollectedViolation, ResolvedDescriptor, StandIn } from "./types.js";

const { names: formats, patterns: sharedFormatPatterns, int32 } = shared.formats;
const formatPatterns = requestsConfig.formats.patterns;
const { codes, bounds } = requestsConfig.violations;
const metadataKey = pattern(requestsConfig.wire.headers.metadata_key);
const metadataValue = pattern(requestsConfig.wire.headers.metadata_value);
const uuidText = pattern(shared.patterns.uuid);
const dateText = pattern(sharedFormatPatterns.date);
const dateTimeText = pattern(sharedFormatPatterns.date_time);
const httpDateText = pattern(formatPatterns.http_date);
const uriForbidden = pattern(formatPatterns.uri_forbidden);
const memberTypes = shared.contract.member_types;
const formatChecks: ReadonlyMap<string, (value: string) => boolean> = new Map([
  [formats.uuid, (value) => uuidText.test(value)],
  [formats.date, (value) => dateText.test(value) && Number.isFinite(Date.parse(value))],
  [formats.date_time, (value) => dateTimeText.test(value) && Number.isFinite(Date.parse(value))],
  [formats.http_date, (value) => httpDateText.test(value) && Number.isFinite(Date.parse(value))],
  [formats.byte, isCanonicalBase64],
  [formats.uri, (value) => {
    try { return new URL(value).href.length > 0 && !uriForbidden.test(value); } catch { return false; }
  }],
]);

function formatMatches(value: string, format: string): boolean {
  return formatChecks.get(format)?.(value) ?? true;
}

export function formatHolds(value: unknown, format: string, standIn?: StandIn): boolean | undefined {
  if (typeof value === "string") {
    const check = formatChecks.get(format);
    if (check === undefined) return true;
    const text = standIn === undefined ? value : standIn.text();
    return text === undefined ? undefined : check(text);
  }
  if (typeof value === "number" && format === formats.int32) return Number.isInteger(value) && value >= int32.minimum && value <= int32.maximum;
  return true;
}

function contentViolations(text: string, descriptor: ResolvedDescriptor, key: string, path: string, violations: CollectedViolation[]): void {
  if (descriptor.pattern !== undefined) {
    try { if (!new RegExp(descriptor.pattern, requestsConfig.formats.contract_pattern_flags).test(text)) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.pattern)); }
    catch { violations.push({ key, path, code: codes.malformed_value }); }
  }
  if (descriptor.format && !formatMatches(text, descriptor.format)) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.format));
}

export function validateValue(value: unknown, descriptor: ResolvedDescriptor, key: string, path: string, violations: CollectedViolation[], standIns?: ReadonlyMap<string, StandIn>): void {
  if (descriptor.metadata_header && isPlainJsonObject(value)) {
    const seen = new Set<string>();
    for (const [name, text] of Object.entries(value)) {
      const canonical = name.toLowerCase();
      if (!metadataKey.test(name) || seen.has(canonical) || typeof text !== "string" || !metadataValue.test(text) || text !== text.trim()) {
        violations.push({ key, path: memberPath(path, name), code: codes.malformed_value });
      }
      seen.add(canonical);
    }
    return;
  }
  if (value === null && descriptor.nullable === true) return;
  if (descriptor.type === memberTypes.dynamic_scalar || descriptor.type === memberTypes.discriminated_scalar) {
    if (!(value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value))) violations.push(violationOf(descriptor, key, path, codes.wrong_type));
    return;
  }
  const matches = descriptor.type === memberTypes.string ? typeof value === "string"
    : descriptor.type === memberTypes.integer ? typeof value === "number" && Number.isSafeInteger(value)
    : descriptor.type === memberTypes.number ? typeof value === "number" && Number.isFinite(value)
    : descriptor.type === memberTypes.boolean ? typeof value === "boolean"
    : descriptor.type === memberTypes.array ? isPlainJsonArray(value)
    : descriptor.type === memberTypes.binary ? typeof value === "string"
    : isPlainJsonObject(value);
  if (!matches) { violations.push(violationOf(descriptor, key, path, codes.wrong_type)); return; }
  const standIn = typeof value === "string" ? standIns?.get(value) : undefined;
  const same = (entry: unknown): boolean => standIn === undefined ? entry === value : typeof entry === "string" && digestHex(entry) === standIn.sha256;
  if (descriptor.permitted_values && descriptor.values_closed !== false && !descriptor.permitted_values.some(same) && !descriptor.deprecated_values?.some((entry) => same(entry.value))) violations.push(violationOf(descriptor, key, path, codes.value_not_permitted));
  if (descriptor.not_values?.some(same)) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.not_values));
  if (typeof value === "string") {
    const length = standIn?.characters ?? value.length;
    const short = descriptor.min_length !== undefined && length < descriptor.min_length;
    const long = descriptor.max_length !== undefined && length > descriptor.max_length;
    if (short) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.min_length));
    if (long) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.max_length));
    const checked = descriptor.pattern !== undefined || descriptor.format !== undefined && formatChecks.has(descriptor.format);
    const text = standIn === undefined ? value : checked ? standIn.text() : undefined;
    if (text !== undefined) contentViolations(text, descriptor, key, path, violations);
    else if (checked && !short && !long) {
      if (descriptor.pattern !== undefined) violations.push({ key, path, code: codes.spooled_unavailable, bound: bounds.pattern });
      if (descriptor.format !== undefined && formatChecks.has(descriptor.format)) violations.push({ key, path, code: codes.spooled_unavailable, bound: bounds.format });
    }
  }
  if (typeof value === "number") {
    if (descriptor.minimum !== undefined && (descriptor.exclusive_minimum ? value <= descriptor.minimum : value < descriptor.minimum)) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.minimum));
    if (descriptor.maximum !== undefined && (descriptor.exclusive_maximum ? value >= descriptor.maximum : value > descriptor.maximum)) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.maximum));
    if (descriptor.format === formats.int32 && (value < int32.minimum || value > int32.maximum || !Number.isInteger(value))) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.format));
  }
  if (Array.isArray(value)) {
    if (descriptor.min_items !== undefined && value.length < descriptor.min_items) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.min_items));
    if (descriptor.max_items !== undefined && value.length > descriptor.max_items) violations.push(violationOf(descriptor, key, path, codes.constraint_violated, bounds.max_items));
    if (descriptor.items) for (const [index, entry] of value.entries()) validateValue(entry, descriptor.items, key, indexPath(path, index), violations, standIns);
  }
  if (isPlainJsonObject(value) && descriptor.min_properties !== undefined && Object.keys(value).length < descriptor.min_properties) violations.push({ key, path, code: codes.constraint_violated, bound: bounds.min_properties, limit: descriptor.min_properties, ...(descriptor.members === undefined ? {} : { members: descriptor.members.map((member) => member.name) }) });
  if (isPlainJsonObject(value) && descriptor.members) {
    for (const member of descriptor.members) {
      const found = dotted(value, member.name);
      if (member.required && !found.present) violations.push(violationOf(member, key, memberPath(path, member.name), codes.missing_required));
      else if (found.present) validateValue(found.value, member, key, memberPath(path, member.name), violations, standIns);
    }
    validateUnknownMembers(value, descriptor.members, key, path, violations);
  }
}
