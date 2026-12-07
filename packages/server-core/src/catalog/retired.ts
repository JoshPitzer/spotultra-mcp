import { ApiOperationsError } from "../shared/errors.js";
import type { JsonObject } from "../shared/json.js";
import { catalogConfig } from "./config.js";
import { markerViews, parseMarker, type MarkedEntry, type MarkerRecord, type MarkerReplacement } from "./marker.js";

const { retired: settings } = catalogConfig;

export type RetiredRecord = MarkerRecord;

export interface RetiredView {
  readonly removed_on: string | null;
  readonly evidence: string;
  readonly replaced_by?: readonly MarkerReplacement[];
  readonly no_replacement?: { readonly reason: string };
  readonly message: string;
}

interface Named extends MarkedEntry {
  readonly retired?: RetiredRecord;
}

export function parseRetired(id: string, value: unknown): RetiredRecord | undefined {
  return parseMarker(settings, id, value);
}

export function retiredViews<T extends Named>(entries: readonly T[]): ReadonlyMap<string, RetiredView> {
  return markerViews(settings, entries, (entry) => entry.retired, (target) => (target.retired === undefined ? undefined : settings.errors.reasons.replacement_retired)) as unknown as ReadonlyMap<string, RetiredView>;
}

export function retiredError(id: string, view: RetiredView): ApiOperationsError {
  return new ApiOperationsError(settings.code, view.message, { operation: id, retired: view as unknown as JsonObject });
}
