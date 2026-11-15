import { digestHex } from "../shared/digest.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import type { JsonObject } from "../shared/json.js";
import { sourcesConfig } from "./config.js";
import { interleave, shapeViolations } from "./shape.js";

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
  readonly schema_version: string;
  readonly document: string;
  readonly gaps: readonly CapabilityGap[];
}

export interface GapLayer {
  readonly status: GapStatus;
  readonly file: string;
  readonly code?: string;
  readonly reason?: string;
  readonly schema_version?: string;
  readonly sha256?: string;
  readonly count: number;
  match(text: string): readonly CapabilityGap[];
  notFor(operation: string): readonly { readonly gap: CapabilityGap; readonly is: string }[];
}

export interface GapOperation {
  readonly id: string;
  readonly retired: boolean;
}

export type GapReader = (relativePath: string, maxBytes: number) => Promise<string>;

const { layout, errors, shape } = sourcesConfig;
const reasons = errors.gaps.reasons;
const separator = pattern(layout.gap_word_separator);

const stemming = layout.gap_stemming;
const keptAfter: Readonly<Record<string, string>> = stemming.kept_after;

function stem(word: string): string {
  let base = word;
  for (const suffix of stemming.suffixes) {
    if (!base.endsWith(suffix) || base.length - suffix.length < stemming.minimum_stem) continue;
    const before = base.charAt(base.length - suffix.length - 1);
    if (keptAfter[suffix] === before) continue;
    base = base.slice(0, base.length - suffix.length);
    break;
  }
  return base.length > stemming.minimum_stem && base.endsWith(stemming.final_letter) ? base.slice(0, -stemming.final_letter.length) : base;
}

function words(text: string): readonly string[] {
  return text.normalize(shared.text.normalization).toLowerCase().split(separator).filter((word) => word.length > 0).map(stem);
}

const uncounted: ReadonlySet<string> = new Set(layout.gap_uncounted_words.flatMap(words));

function follows(said: readonly string[], terms: readonly string[], at: number, term: number): boolean {
  if (term === terms.length) return true;
  let between = 0;
  for (let next = at + 1; next < said.length; next += 1) {
    const word = said[next] as string;
    if (word === terms[term] && follows(said, terms, next, term + 1)) return true;
    if (uncounted.has(word)) continue;
    between += 1;
    if (between > layout.gap_word_window) return false;
  }
  return false;
}

function inOrder(said: readonly string[], terms: readonly string[]): boolean {
  return said.some((word, start) => word === terms[0] && follows(said, terms, start, 1));
}

function layer(status: GapStatus, extra: Partial<GapLayer> = {}): GapLayer {
  return Object.freeze({ status, file: layout.gaps_file, count: 0, match: () => [], notFor: () => [], ...extra });
}

function unavailable(reason: string): GapLayer {
  return layer("unavailable", { code: errors.gaps.code, reason });
}

function missing(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === layout.missing_file_code;
}

export async function loadGaps(read: GapReader, operations: readonly GapOperation[]): Promise<GapLayer> {
  const file = layout.gaps_file;
  let content: string;
  try { content = await read(file, layout.file_max_bytes); }
  catch (error) { return missing(error) ? layer("absent") : unavailable(interleave(errors.gaps.unreadable, [file])); }
  let value: unknown;
  try { value = JSON.parse(content) as unknown; } catch { return unavailable(interleave(errors.gaps.unreadable, [file])); }
  const version = (value as { readonly schema_version?: unknown } | null)?.schema_version;
  if (typeof version !== "string" || !shape.gaps_versions.includes(version)) {
    return unavailable(interleave(errors.gaps.schema_unsupported, [JSON.stringify(version) ?? String(version), shape.gaps_versions.join(errors.violations.list_separator)]));
  }
  const violations = shapeViolations(value, shape.root_shapes.gaps, layout.max_violations_per_file);
  const document = value as GapDocument;
  if (violations.length || document.document !== shape.documents.gaps) return unavailable(interleave(errors.gaps.shape, [file, violations.join(errors.violations.separator)]));
  const live = new Set(operations.filter((operation) => !operation.retired).map((operation) => operation.id));
  const invalid: string[] = [];
  const ids = new Set<string>();
  for (const gap of document.gaps) {
    if (ids.has(gap.id)) invalid.push(interleave(reasons.duplicate, [gap.id]));
    ids.add(gap.id);
    if (!gap.phrases.some((phrase) => words(phrase).length > 0)) invalid.push(interleave(reasons.no_phrases, [gap.id]));
    for (const entry of [...gap.nearest, ...gap.not ?? []]) if (!live.has(entry.operation)) invalid.push(interleave(reasons.operation_unknown, [entry.operation]));
  }
  if (invalid.length) return unavailable(interleave(errors.gaps.invalid, [file, invalid.slice(0, layout.max_violations_per_file).join(errors.violations.separator)]));
  const gaps = document.gaps.map((gap) => Object.freeze({ ...gap, terms: gap.phrases.map(words).filter((terms) => terms.length > 0) }));
  return layer("available", {
    schema_version: version, sha256: digestHex(content), count: gaps.length,
    match(text) {
      const said = words(text);
      return gaps.filter((gap) => gap.terms.some((terms) => inOrder(said, terms))).map(({ terms: _terms, ...gap }) => gap);
    },
    notFor(operation) {
      return gaps.flatMap(({ terms: _terms, ...gap }) => (gap.not ?? []).filter((entry) => entry.operation === operation).map((entry) => ({ gap, is: entry.is })));
    },
  });
}

export function gapView(gap: CapabilityGap, name: (operation: string) => string): JsonObject {
  return {
    id: gap.id, capability: gap.capability, available: false, statement: gap.statement,
    evidence: gap.evidence.map((entry) => ({ source: entry.source, says: entry.says })),
    nearest: gap.nearest.map((entry) => ({ id: entry.operation, operation: name(entry.operation), gives: entry.gives })),
    ...(gap.not === undefined ? {} : { not_this: gap.not.map((entry) => ({ id: entry.operation, operation: name(entry.operation), is: entry.is })) }),
  };
}

export function gapLayerView(gaps: GapLayer): JsonObject {
  return {
    status: gaps.status, file: gaps.file,
    ...(gaps.code === undefined ? {} : { code: gaps.code }),
    ...(gaps.reason === undefined ? {} : { reason: gaps.reason }),
    ...(gaps.schema_version === undefined ? {} : { schema_version: gaps.schema_version }),
    ...(gaps.status === "available" ? { gaps: gaps.count } : {}),
  };
}
