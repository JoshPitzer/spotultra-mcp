import { corpusRequestInputs, isObject, pattern, retiredError, shared, type OperationCatalog } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import { operationsConfig } from "./config.js";
import type { ConfiguredOperation, OperationIdentity, Operations } from "./table.js";

const { capabilities, schema } = operationsConfig;
const admin = pattern(operationsConfig.admin_path);

function exact(value: unknown, names: readonly string[]): value is Record<string, unknown> {
  return isObject(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

function binding(value: unknown, inputs: readonly string[]): ConfiguredOperation {
  if (!exact(value, schema.binding)) refuse(errors.bindings_invalid);
  const { id, name, path, slots } = value;
  if (typeof id !== "string" || typeof name !== "string" || typeof path !== "string" || !exact(slots, inputs)) refuse(errors.bindings_invalid);
  const targets = Object.values(slots);
  if (targets.some(target => typeof target !== "string") || new Set(targets).size !== targets.length) refuse(errors.bindings_invalid);
  return Object.freeze({ id, name, path, slots: Object.freeze(slots) as Readonly<Record<string, string>> });
}

async function readBindings(catalog: OperationCatalog): Promise<Operations> {
  let doc: unknown;
  try { doc = JSON.parse(await catalog.readText(shared.corpus.cli_bindings, shared.limits.contract_max_bytes)); }
  catch { refuse(errors.bindings_invalid); }
  if (!exact(doc, schema.root) || doc.document !== schema.document || !exact(doc.operations, Object.keys(capabilities))) refuse(errors.bindings_invalid);
  const rows = doc.operations;
  return Object.freeze(Object.fromEntries(Object.entries(capabilities).map(([role, spec]) => {
    const row = rows[role];
    const both = "personal" in spec && spec.personal;
    if (!exact(row, both ? schema.both : schema.workspace)) refuse(errors.bindings_invalid);
    const workspace = binding(row.workspace, spec.inputs);
    const personal = both ? binding(row.personal, spec.inputs.filter(input => input !== operationsConfig.arguments.workspace)) : undefined;
    return [role, Object.freeze({ workspace, ...(personal ? { personal } : {}) })];
  }))) as Operations;
}

type Resolved = Awaited<ReturnType<typeof corpusRequestInputs>>;

export interface CheckedOperations {
  readonly operations: Operations;
  readonly identities: ReadonlyMap<string, OperationIdentity>;
  readonly resolved: ReadonlyMap<string, Resolved>;
}

export async function checkOperations(catalog: OperationCatalog, tracking: readonly ConfiguredOperation[] = []): Promise<CheckedOperations> {
  const operations = await readBindings(catalog);
  const identities = new Map<string, OperationIdentity>();
  const resolved = new Map<string, Resolved>();
  async function check(configured: ConfiguredOperation, spec?: { capability: string; effect: string; expand?: string }) {
    const { id, name, path, slots } = configured;
    let entry;
    try { entry = catalog.entry(id); } catch { refuse(errors.operation_mismatch, id); }
    if (admin.test(entry.path)) refuse(errors.operation_admin, id);
    if (entry.retired !== undefined) throw retiredError(entry.id, entry.retired);
    if (entry.id !== id || entry.operation !== name || entry.path !== path || identities.has(id) ||
        (spec && (entry.capability !== spec.capability || entry.effect !== spec.effect))) refuse(errors.operation_mismatch, id);
    identities.set(id, { plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256 });
    const inputs = await corpusRequestInputs(catalog, entry);
    resolved.set(id, inputs);
    const mapped = new Set(Object.values(slots));
    const usable = inputs.slots.filter(input => !input.server_owned && !input.descriptor.credential_input);
    if (usable.some(input => input.required && !mapped.has(input.key)) ||
        Object.entries(slots).some(([key, target]) => key === spec?.expand
          ? !inputs.wrappers.includes(target) || !usable.some(input => input.key.startsWith(target + shared.addresses.member_separator))
          : !usable.some(input => input.key === target))) refuse(errors.operation_mismatch, id);
  }
  await Promise.all([
    ...Object.entries(operations).flatMap(([role, columns]) => {
      const spec = capabilities[role as keyof Operations];
      return [check(columns.workspace, spec), ...(columns.personal ? [check(columns.personal, spec)] : [])];
    }),
    ...tracking.map(operation => check(operation)),
  ]);
  return { operations, identities, resolved };
}
