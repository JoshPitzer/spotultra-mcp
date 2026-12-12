import { ApiOperationsError } from "../shared/errors.js";
import type { JsonObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { interleave } from "../shared/interleave.js";

interface MarkerSettings {
  readonly record_keys: readonly string[];
  readonly required_keys: readonly string[];
  readonly replacement_keys: readonly string[];
  readonly no_replacement_keys: readonly string[];
  readonly keys: { readonly date: string; readonly evidence: string; readonly replaced_by: string; readonly no_replacement: string; readonly operation: string; readonly when: string; readonly reason: string };
  readonly date: { readonly source: string; readonly flags: string };
  readonly texts: { readonly marked: readonly string[]; readonly marked_on: readonly string[]; readonly replaced_by: readonly string[]; readonly replacement: readonly string[]; readonly separator: string; readonly when_notes: string; readonly no_replacement: readonly string[] };
  readonly errors: { readonly record: { readonly code: string; readonly parts: readonly string[] }; readonly reasons: { readonly shape: string; readonly date: string; readonly evidence: string; readonly replaced_by: string; readonly no_replacement: string; readonly replacement_unknown: string; readonly replacement_self: string } };
}

interface MarkerReplacementRecord {
  readonly operation: string;
  readonly when?: string;
}

export interface MarkerRecord {
  readonly date: string | null;
  readonly evidence: string;
  readonly replaced_by?: readonly MarkerReplacementRecord[];
  readonly no_replacement?: { readonly reason: string };
}

export interface MarkerReplacement {
  readonly id: string;
  readonly operation: string;
  readonly method?: string;
  readonly path?: string;
  readonly description: string;
  readonly when?: string;
}

export interface MarkedEntry {
  readonly id: string;
  readonly operation: string;
  readonly method?: string;
  readonly path?: string;
  readonly summary: string;
}

export function invalidMarker(settings: MarkerSettings, id: string, reason: string): never {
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

export function parseMarker(settings: MarkerSettings, id: string, value: unknown): MarkerRecord | undefined {
  if (value === undefined) return undefined;
  const { keys, errors: { reasons } } = settings;
  if (!plain(value) || !closed(value, settings.record_keys) || !settings.required_keys.every((key) => Object.hasOwn(value, key))
    || (value[keys.replaced_by] === undefined) === (value[keys.no_replacement] === undefined)) invalidMarker(settings, id, reasons.shape);
  const date = value[keys.date];
  if (date !== null && (typeof date !== "string" || !pattern(settings.date).test(date) || Number.isNaN(Date.parse(date)))) invalidMarker(settings, id, reasons.date);
  const evidence = value[keys.evidence];
  if (!text(evidence)) invalidMarker(settings, id, reasons.evidence);
  const base = { date: date as string | null, evidence };
  if (value[keys.no_replacement] !== undefined) {
    const none = value[keys.no_replacement];
    if (!plain(none) || !closed(none, settings.no_replacement_keys) || !text(none[keys.reason])) invalidMarker(settings, id, reasons.no_replacement);
    return Object.freeze({ ...base, no_replacement: Object.freeze({ reason: none[keys.reason] as string }) });
  }
  const list = value[keys.replaced_by];
  if (!Array.isArray(list) || list.length === 0) invalidMarker(settings, id, reasons.replaced_by);
  const replacements = list.map((item: unknown) => {
    if (!plain(item) || !closed(item, settings.replacement_keys) || !text(item[keys.operation]) || (item[keys.when] !== undefined && !text(item[keys.when]))) invalidMarker(settings, id, reasons.replaced_by);
    return Object.freeze({ operation: item[keys.operation] as string, ...(item[keys.when] === undefined ? {} : { when: item[keys.when] as string }) });
  });
  if (new Set(replacements.map((item) => item.operation)).size !== replacements.length) invalidMarker(settings, id, reasons.replaced_by);
  return Object.freeze({ ...base, replaced_by: Object.freeze(replacements) });
}

function message(settings: MarkerSettings, entry: MarkedEntry, record: MarkerRecord, replacements: readonly MarkerReplacement[]): string {
  const { texts } = settings;
  const head = record.date === null
    ? interleave(texts.marked, [entry.id, entry.operation])
    : interleave(texts.marked_on, [entry.id, entry.operation, record.date]);
  if (record.no_replacement !== undefined) return head + interleave(texts.no_replacement, [record.no_replacement.reason]);
  const named = replacements.map((item) => interleave(texts.replacement, [item.id, item.operation])).join(texts.separator);
  return head + interleave(texts.replaced_by, [named]) + (replacements.some((item) => item.when !== undefined) ? texts.when_notes : "");
}

export function markerViews<T extends MarkedEntry>(settings: MarkerSettings, entries: readonly T[], recordOf: (entry: T) => MarkerRecord | undefined, unusable: (target: T) => string | undefined): ReadonlyMap<string, JsonObject> {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const views = new Map<string, JsonObject>();
  const { reasons } = settings.errors;
  for (const entry of entries) {
    const record = recordOf(entry);
    if (record === undefined) continue;
    const replacements = (record.replaced_by ?? []).map((item) => {
      const target = byId.get(item.operation);
      if (item.operation === entry.id) invalidMarker(settings, entry.id, reasons.replacement_self);
      if (target === undefined) invalidMarker(settings, entry.id, reasons.replacement_unknown + item.operation);
      const refused = unusable(target);
      if (refused !== undefined) invalidMarker(settings, entry.id, refused + item.operation);
      return Object.freeze({
        id: target.id, operation: target.operation,
        ...(target.method === undefined ? {} : { method: target.method }),
        ...(target.path === undefined ? {} : { path: target.path }),
        description: target.summary,
        ...(item.when === undefined ? {} : { when: item.when }),
      });
    });
    views.set(entry.id, Object.freeze({
      [settings.keys.date]: record.date, evidence: record.evidence,
      ...(record.no_replacement === undefined ? { replaced_by: Object.freeze(replacements) } : { no_replacement: record.no_replacement }),
      message: message(settings, entry, record, replacements),
    }) as unknown as JsonObject);
  }
  return views;
}
