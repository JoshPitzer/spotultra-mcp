import { mapBounded } from "../catalog/concurrency.js";
import { digestHex } from "../shared/digest.js";
import { shared } from "../shared/config.js";
import { sourcesConfig } from "./config.js";
import { interleave, shapeViolations } from "./shape.js";
import type { LoadedValueSource, ValueSourceDocument, ValueSourceFailure, ValueSourceLayer } from "./types.js";

export interface ValueSourceOperation {
  readonly id: string;
  readonly plane: string;
  readonly reference_id: string;
}

export type ValueSourceReader = (relativePath: string, maxBytes: number) => Promise<string>;

const { layout, errors, shape } = sourcesConfig;

function corpusPath(...segments: string[]): string {
  return segments.join(shared.paths.separator);
}

function parse(textValue: string): unknown {
  try { return JSON.parse(textValue) as unknown; } catch { return undefined; }
}

function missing(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === layout.missing_file_code;
}

function unavailable(code: string, reason: string, rulesFile: string): ValueSourceLayer {
  return Object.freeze({ status: "unavailable", code, reason, rules_file: rulesFile, failures: [], operation: () => undefined });
}

async function loadOperation(read: ValueSourceReader, operation: ValueSourceOperation, schemaVersion: string): Promise<LoadedValueSource | ValueSourceFailure> {
  const file = corpusPath(operation.id, layout.operation_document);
  const failure = (parts: readonly string[], detail: string): ValueSourceFailure => ({ id: operation.id, file, problem: interleave(parts, [detail]) });
  let content: string;
  try { content = await read(file, layout.file_max_bytes); }
  catch (error) { return missing(error) ? failure(errors.operation.missing, file) : failure(errors.operation.unreadable, file); }
  const value = parse(content);
  if (value === undefined) return failure(errors.operation.unreadable, file);
  const violations = shapeViolations(value, shape.root_shapes.operation, layout.max_violations_per_file);
  if (violations.length) return failure(errors.operation.shape, violations.join(errors.violations.separator));
  const document = value as ValueSourceDocument;
  if (document.schema_version !== schemaVersion) return failure(errors.operation.schema, document.schema_version);
  if (document.document !== shape.documents.operation || document.plane !== operation.plane || document.spotultra_id !== operation.reference_id || document.rules !== layout.rules_file) return failure(errors.operation.identity, file);
  return Object.freeze({ id: operation.id, file, sha256: digestHex(content), document });
}

export async function loadValueSources(read: ValueSourceReader, operations: readonly ValueSourceOperation[]): Promise<ValueSourceLayer> {
  const rulesFile = corpusPath(layout.rules_file);
  let content: string;
  try { content = await read(rulesFile, layout.file_max_bytes); }
  catch (error) {
    return missing(error)
      ? unavailable(errors.unavailable.code, interleave(errors.unavailable.rules_missing, [rulesFile]), rulesFile)
      : unavailable(errors.unavailable.code, interleave(errors.unavailable.rules_unreadable, [rulesFile]), rulesFile);
  }
  const rules = parse(content);
  if (rules === undefined) return unavailable(errors.unavailable.code, interleave(errors.unavailable.rules_unreadable, [rulesFile]), rulesFile);
  const version = (rules as { readonly schema_version?: unknown }).schema_version;
  if (typeof version !== "string" || !shape.schema_versions.includes(version)) {
    return unavailable(errors.unavailable.code, interleave(errors.unavailable.schema_unsupported, [JSON.stringify(version) ?? String(version), shape.schema_versions.join(errors.violations.list_separator)]), rulesFile);
  }
  const violations = shapeViolations(rules, shape.root_shapes.rules, layout.max_violations_per_file);
  const documentName = (rules as { readonly document?: unknown }).document;
  if (violations.length || documentName !== shape.documents.rules) {
    return unavailable(errors.unavailable.code, interleave(errors.unavailable.rules_shape, [rulesFile, violations.join(errors.violations.separator)]), rulesFile);
  }
  const loaded = await mapBounded(operations, layout.read_concurrency, (operation) => loadOperation(read, operation, version));
  const byId = new Map(loaded.map((entry) => [entry.id, entry]));
  const failures = loaded.filter((entry): entry is ValueSourceFailure => "problem" in entry);
  return Object.freeze({
    status: failures.length ? "degraded" : "available",
    schema_version: version,
    rules_file: rulesFile,
    rules_sha256: digestHex(content),
    failures: Object.freeze(failures),
    operation: (id: string) => byId.get(id),
  });
}
