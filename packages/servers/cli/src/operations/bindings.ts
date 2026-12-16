import { corpusRequestInputs, pattern, retiredError, shared, type OperationCatalog } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import { parseBindings } from "./mapping.js";
import { operationsConfig } from "./config.js";
import type { ConfiguredOperation, OperationIdentity, Operations } from "./table.js";

const { capabilities } = operationsConfig;
const admin = pattern(operationsConfig.admin_path);

function entryFor(catalog: OperationCatalog, id: string) {
  try { return catalog.entry(id); } catch { refuse(errors.operation_mismatch, id); }
}

function binding(catalog: OperationCatalog, id: string, slots: ConfiguredOperation["slots"]): ConfiguredOperation {
  const { operation: name, path } = entryFor(catalog, id);
  return Object.freeze({ id, name, path, slots: Object.freeze(slots) });
}

async function readBindings(catalog: OperationCatalog): Promise<Operations> {
  let text: string;
  try { text = await catalog.readText(shared.corpus.cli_bindings, shared.limits.contract_max_bytes); }
  catch { refuse(errors.bindings_invalid); }
  const rows = parseBindings(text);
  return Object.freeze(Object.fromEntries(Object.entries(rows).map(([role, row]) => {
    const slots: ConfiguredOperation["slots"] = row.slots ?? {};
    const workspace = binding(catalog, row.workspace, slots);
    const personal = row.personal ? binding(catalog, row.personal,
      Object.fromEntries(Object.entries(slots).filter(([key]) => key !== operationsConfig.arguments.workspace))) : undefined;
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
    const entry = entryFor(catalog, id);
    if (admin.test(entry.path)) refuse(errors.operation_admin, id);
    if (entry.retired !== undefined) throw retiredError(entry.id, entry.retired);
    if (entry.id !== id || entry.operation !== name || entry.path !== path || identities.has(id) ||
        (spec && (entry.capability !== spec.capability || entry.effect !== spec.effect))) refuse(errors.operation_mismatch, id);
    identities.set(id, { plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256 });
    const inputs = await corpusRequestInputs(catalog, entry);
    if (inputs.contract.operation !== name || inputs.contract.path !== path) refuse(errors.operation_mismatch, id);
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
