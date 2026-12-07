import { catalogConfig } from "./config.js";
import { invalidMarker, markerViews, parseMarker, type MarkedEntry, type MarkerRecord, type MarkerReplacement } from "./marker.js";

const { deprecated: settings } = catalogConfig;

export type DeprecatedRecord = MarkerRecord;

export interface DeprecatedView {
  readonly retires_on: string | null;
  readonly evidence: string;
  readonly replaced_by?: readonly MarkerReplacement[];
  readonly no_replacement?: { readonly reason: string };
  readonly message: string;
}

interface Named extends MarkedEntry {
  readonly retired?: MarkerRecord;
  readonly deprecated?: DeprecatedRecord;
}

export function parseDeprecated(id: string, value: unknown, retired: unknown): DeprecatedRecord | undefined {
  if (value !== undefined && retired !== undefined) invalidMarker(settings, id, settings.errors.reasons.both);
  return parseMarker(settings, id, value);
}

export function deprecatedViews<T extends Named>(entries: readonly T[]): ReadonlyMap<string, DeprecatedView> {
  const { reasons } = settings.errors;
  return markerViews(settings, entries, (entry) => entry.deprecated, (target) => (target.retired !== undefined ? reasons.replacement_retired : target.deprecated !== undefined ? reasons.replacement_deprecated : undefined)) as unknown as ReadonlyMap<string, DeprecatedView>;
}
