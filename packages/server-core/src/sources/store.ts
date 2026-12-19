import { isObject } from "../shared/json.js";
import { mapBounded } from "../catalog/concurrency.js";
import { digestHex } from "../shared/digest.js";
import { shared } from "../shared/config.js";
import { interleave } from "../shared/interleave.js";
import { acquireSource } from "./acquire.js";
import { sourcesConfig } from "./config.js";
import { KEYS, shapeViolations } from "./shape.js";
import type { LoadedValueSource, ValueSourceDocument, ValueSourceFailure, ValueSourceLayer, ValueSourceStatus } from "./types.js";

interface ValueSourceOperation {
  readonly id: string;
  readonly plane: string;
  readonly reference_id: string;
}

type ValueSourceReader = (relativePath: string, maxBytes: number) => Promise<string>;

const { layout, errors, shape } = sourcesConfig;
const rulesName = layout.rules_file.split(shared.paths.separator).at(-1);
const statuses = sourcesConfig.statuses as { readonly [K in ValueSourceStatus]: K };

function corpusPath(...segments: string[]): string {
  return segments.join(shared.paths.separator);
}

function unavailable(code: string, reason: string, rulesFile: string): ValueSourceLayer {
  return Object.freeze({ status: statuses.unavailable, code, reason, rules_file: rulesFile, failures: [], operation: () => undefined });
}

async function loadOperation(read: ValueSourceReader, operation: ValueSourceOperation): Promise<LoadedValueSource | ValueSourceFailure> {
  const file = corpusPath(operation.id, layout.operation_document);
  const failure = (parts: readonly string[], detail: string): ValueSourceFailure => ({ id: operation.id, file, problem: interleave(parts, [detail]) });
  const acquired = await acquireSource(read, file, layout.file_max_bytes);
  if (acquired.kind === "missing") return failure(errors.operation.missing, file);
  if (acquired.kind === "unreadable") return failure(errors.operation.unreadable, file);
  const { content, value } = acquired;
  const violations = shapeViolations(value, shape.root_shapes.operation, layout.max_violations_per_file);
  if (violations.length) {
    const problem = failure(errors.operation.shape, violations.join(errors.violations.separator));
    const lists = isObject(value) ? value[KEYS.lists] : undefined;
    return Array.isArray(lists) && lists.some((list) => isObject(list) && KEYS.in_kind in list)
      ? { ...problem, invalidInKind: true } : problem;
  }
  const document = value as ValueSourceDocument;
  const addresses = document[KEYS.members].map((entry) => entry[KEYS.member]);
  const repeated = addresses.find((address, index) => addresses.indexOf(address) !== index);
  if (repeated !== undefined) return failure(errors.operation.shape, interleave(errors.violations.repeated_entry, [repeated, errors.violations.path_root + errors.violations.path_member + KEYS.members]));
  if (document[KEYS.document] !== shape.documents.operation || document[KEYS.plane] !== operation.plane || document[KEYS.spotultra_id] !== operation.reference_id || document[KEYS.rules] !== rulesName) return failure(errors.operation.identity, file);
  return Object.freeze({ id: operation.id, file, sha256: digestHex(content), document });
}

export async function loadValueSources(read: ValueSourceReader, operations: readonly ValueSourceOperation[]): Promise<ValueSourceLayer> {
  const rulesFile = corpusPath(layout.rules_file);
  const acquired = await acquireSource(read, rulesFile, layout.file_max_bytes);
  if (acquired.kind === "missing") return unavailable(errors.unavailable.code, interleave(errors.unavailable.rules_missing, [rulesFile]), rulesFile);
  if (acquired.kind === "unreadable") return unavailable(errors.unavailable.code, interleave(errors.unavailable.rules_unreadable, [rulesFile]), rulesFile);
  const { content, value: rules } = acquired;
  const violations = shapeViolations(rules, shape.root_shapes.rules, layout.max_violations_per_file);
  const documentName = (rules as Readonly<Record<string, unknown>>)[KEYS.document];
  if (violations.length || documentName !== shape.documents.rules) {
    return unavailable(errors.unavailable.code, interleave(errors.unavailable.rules_shape, [rulesFile, violations.join(errors.violations.separator)]), rulesFile);
  }
  const loaded = await mapBounded(operations, layout.read_concurrency, (operation) => loadOperation(read, operation));
  const byId = new Map(loaded.map((entry) => [entry.id, entry]));
  const failures = loaded.filter((entry): entry is ValueSourceFailure => "problem" in entry);
  return Object.freeze({
    status: failures.length ? statuses.degraded : statuses.available,
    rules_file: rulesFile,
    rules_sha256: digestHex(content),
    failures: Object.freeze(failures),
    operation: (id: string) => byId.get(id),
  });
}
