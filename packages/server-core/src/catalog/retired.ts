import { ApiOperationsError } from "../shared/errors.js";
import type { JsonObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { interleave } from "../shared/interleave.js";
import { catalogConfig } from "./config.js";

const { retired: settings } = catalogConfig;
const datePattern = pattern(settings.date);
const reasons = settings.errors.reasons;
const keys = settings.keys;

export interface RetiredReplacementRecord {
  readonly operation: string;
  readonly when?: string;
}

export interface RetiredRecord {
  readonly removed_on: string | null;
  readonly evidence: string;
  readonly replaced_by?: readonly RetiredReplacementRecord[];
  readonly no_replacement?: { readonly reason: string };
}

export interface RetiredReplacement {
  readonly id: string;
  readonly operation: string;
  readonly description: string;
  readonly when?: string;
}

export interface RetiredView {
  readonly removed_on: string | null;
  readonly evidence: string;
  readonly replaced_by?: readonly RetiredReplacement[];
  readonly no_replacement?: { readonly reason: string };
  readonly message: string;
}

interface Named {
  readonly id: string;
  readonly operation: string;
  readonly summary: string;
  readonly retired?: RetiredRecord;
}

function invalid(id: string, reason: string): never {
  throw new ApiOperationsError(settings.errors.record.code, interleave(settings.errors.record.parts, [id, reason]));
}

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function closed(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function parseRetired(id: string, value: unknown): RetiredRecord | undefined {
  if (value === undefined) return undefined;
  if (!plain(value) || !closed(value, settings.record_keys) || !settings.required_keys.every((key) => Object.hasOwn(value, key))
    || (value[keys.replaced_by] === undefined) === (value[keys.no_replacement] === undefined)) invalid(id, reasons.shape);
  const removed = value[keys.removed_on];
  if (removed !== null && (typeof removed !== "string" || !datePattern.test(removed) || Number.isNaN(Date.parse(removed)))) invalid(id, reasons.removed_on);
  const evidence = value[keys.evidence];
  if (!text(evidence)) invalid(id, reasons.evidence);
  const base = { removed_on: removed as string | null, evidence };
  if (value[keys.no_replacement] !== undefined) {
    const none = value[keys.no_replacement];
    if (!plain(none) || !closed(none, settings.no_replacement_keys) || !text(none[keys.reason])) invalid(id, reasons.no_replacement);
    return Object.freeze({ ...base, no_replacement: Object.freeze({ reason: none[keys.reason] as string }) });
  }
  const list = value[keys.replaced_by];
  if (!Array.isArray(list) || list.length === 0) invalid(id, reasons.replaced_by);
  const replacements = list.map((item: unknown) => {
    if (!plain(item) || !closed(item, settings.replacement_keys) || !text(item[keys.operation]) || (item[keys.when] !== undefined && !text(item[keys.when]))) invalid(id, reasons.replaced_by);
    return Object.freeze({ operation: item[keys.operation] as string, ...(item[keys.when] === undefined ? {} : { when: item[keys.when] as string }) });
  });
  if (new Set(replacements.map((item) => item.operation)).size !== replacements.length) invalid(id, reasons.replaced_by);
  return Object.freeze({ ...base, replaced_by: Object.freeze(replacements) });
}

function message(entry: Named, record: RetiredRecord, replacements: readonly RetiredReplacement[]): string {
  const { texts } = settings;
  const head = record.removed_on === null
    ? interleave(texts.retired, [entry.id, entry.operation])
    : interleave(texts.retired_on, [entry.id, entry.operation, record.removed_on]);
  if (record.no_replacement !== undefined) return head + interleave(texts.no_replacement, [record.no_replacement.reason]);
  const named = replacements.map((item) => interleave(texts.replacement, [item.id, item.operation])).join(texts.separator);
  return head + interleave(texts.replaced_by, [named]) + (replacements.some((item) => item.when !== undefined) ? texts.when_notes : "");
}

export function retiredViews<T extends Named>(entries: readonly T[]): ReadonlyMap<string, RetiredView> {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const views = new Map<string, RetiredView>();
  for (const entry of entries) {
    const record = entry.retired;
    if (record === undefined) continue;
    const replacements = (record.replaced_by ?? []).map((item) => {
      const target = byId.get(item.operation);
      if (item.operation === entry.id) invalid(entry.id, reasons.replacement_self);
      if (target === undefined) invalid(entry.id, reasons.replacement_unknown + item.operation);
      if (target.retired !== undefined) invalid(entry.id, reasons.replacement_retired + item.operation);
      return Object.freeze({ id: target.id, operation: target.operation, description: target.summary, ...(item.when === undefined ? {} : { when: item.when }) });
    });
    views.set(entry.id, Object.freeze({
      removed_on: record.removed_on, evidence: record.evidence,
      ...(record.no_replacement === undefined ? { replaced_by: Object.freeze(replacements) } : { no_replacement: record.no_replacement }),
      message: message(entry, record, replacements),
    }));
  }
  return views;
}

export function retiredError(id: string, view: RetiredView): ApiOperationsError {
  return new ApiOperationsError(settings.code, view.message, { operation: id, retired: view as unknown as JsonObject });
}
