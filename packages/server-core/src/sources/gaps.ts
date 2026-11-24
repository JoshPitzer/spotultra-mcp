import { digestHex } from "../shared/digest.js";
import type { JsonObject } from "../shared/json.js";
import { interleave } from "../shared/interleave.js";
import { sourcesConfig } from "./config.js";
import { KEYS, shapeViolations } from "./shape.js";

export type GapStatus = "absent" | "available" | "unavailable";

export interface GapEvidence {
  readonly source: string;
  readonly says: string;
}

export interface GapNearest {
  readonly operation: string;
  readonly gives: string;
}

export interface GapNot {
  readonly operation: string;
  readonly is: string;
}

export interface CapabilityGap {
  readonly id: string;
  readonly capability: string;
  readonly phrases: readonly string[];
  readonly statement: string;
  readonly evidence: readonly GapEvidence[];
  readonly nearest: readonly GapNearest[];
  readonly not?: readonly GapNot[];
}

interface GapDocument {
  readonly document: string;
  readonly gaps: readonly CapabilityGap[];
}

export interface GapLayer {
  readonly status: GapStatus;
  readonly file: string;
  readonly code?: string;
  readonly reason?: string;
  readonly sha256?: string;
  readonly count: number;
}

export interface GapOperation {
  readonly id: string;
  readonly retired: boolean;
}

export type GapReader = (relativePath: string, maxBytes: number) => Promise<string>;

const { layout, errors, shape } = sourcesConfig;
const reasons = errors.gaps.reasons;
const statuses = sourcesConfig.statuses as { readonly [K in GapStatus]: K };
function layer(status: GapStatus, extra: Partial<GapLayer> = {}): GapLayer {
  return Object.freeze({ status, file: layout.gaps_file, count: 0, ...extra });
}

function unavailable(reason: string): GapLayer {
  return layer(statuses.unavailable, { code: errors.gaps.code, reason });
}

function missing(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === layout.missing_file_code;
}

export async function loadGaps(read: GapReader, operations: readonly GapOperation[]): Promise<GapLayer> {
  const file = layout.gaps_file;
  let content: string;
  try { content = await read(file, layout.file_max_bytes); }
  catch (error) { return missing(error) ? layer(statuses.absent) : unavailable(interleave(errors.gaps.unreadable, [file])); }
  let value: unknown;
  try { value = JSON.parse(content) as unknown; } catch { return unavailable(interleave(errors.gaps.unreadable, [file])); }
  const violations = shapeViolations(value, shape.root_shapes.gaps, layout.max_violations_per_file);
  const document = value as GapDocument;
  if (violations.length || document[KEYS.document] !== shape.documents.gaps) return unavailable(interleave(errors.gaps.shape, [file, violations.join(errors.violations.separator)]));
  const live = new Set(operations.filter((operation) => !operation.retired).map((operation) => operation.id));
  const invalid: string[] = [];
  const ids = new Set<string>();
  for (const gap of document[KEYS.gaps]) {
    if (ids.has(gap[KEYS.id])) invalid.push(interleave(reasons.duplicate, [gap[KEYS.id]]));
    ids.add(gap[KEYS.id]);
    if (!gap[KEYS.phrases].some((phrase) => phrase.trim().length > 0)) invalid.push(interleave(reasons.no_phrases, [gap[KEYS.id]]));
    for (const entry of [...gap[KEYS.nearest], ...gap[KEYS.not] ?? []]) if (!live.has(entry[KEYS.operation])) invalid.push(interleave(reasons.operation_unknown, [entry[KEYS.operation]]));
  }
  if (invalid.length) return unavailable(interleave(errors.gaps.invalid, [file, invalid.slice(0, layout.max_violations_per_file).join(errors.violations.separator)]));
  return layer(statuses.available, { sha256: digestHex(content), count: document[KEYS.gaps].length });
}

export function gapLayerView(gaps: GapLayer): JsonObject {
  return {
    status: gaps.status, file: gaps.file,
    ...(gaps.code === undefined ? {} : { code: gaps.code }),
    ...(gaps.reason === undefined ? {} : { reason: gaps.reason }),
    ...(gaps.status === statuses.available ? { gaps: gaps.count } : {}),
  };
}
