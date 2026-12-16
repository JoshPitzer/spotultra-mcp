import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { isObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import type { DelegatedScopes } from "../shared/permissions.js";
import { mapBounded } from "./concurrency.js";
import { catalogConfig } from "./config.js";
import { corpusFile, type CorpusReader } from "./reader.js";
import type { CatalogEntry } from "./types.js";

const schema = catalogConfig.permissions;
const input = pattern(schema.input);
const scope = pattern(schema.scope);
export const scopeKinds = Object.freeze(Object.fromEntries(schema.kinds.map(kind => [kind, kind]))) as { readonly [K in DelegatedScopes["kind"]]: K };

function invalid(): never {
  throw new ApiOperationsError(schema.error.code, schema.error.message);
}

function closed(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key));
}

function condition(value: unknown): boolean {
  if (!isObject(value)) return false;
  if (typeof value.context === "string") return !!value.context.trim() && closed(value, schema.context_keys);
  if (!closed(value, schema.condition_keys) || typeof value.input !== "string" || !input.test(value.input)) return false;
  const { input: _input, ...tests } = value;
  return Object.keys(tests).length === 1 && (value.present === true || value.nonempty === true || typeof value.equals === "string" && !!value.equals.trim());
}

function declaration(value: unknown): DelegatedScopes {
  if (!isObject(value) || typeof value.kind !== "string" || !schema.kinds.includes(value.kind)) invalid();
  if (value.kind !== scopeKinds.required) {
    if (!closed(value, schema.other_keys)) invalid();
    return Object.freeze(value) as DelegatedScopes;
  }
  if (!closed(value, schema.required_keys) || !Array.isArray(value.all_of) || !value.all_of.length) invalid();
  for (const group of value.all_of) {
    if (!isObject(group) || !closed(group, schema.group_keys) || !Array.isArray(group.any_of) || !group.any_of.length) invalid();
    const seen = new Set<string>();
    for (const name of group.any_of) {
      if (typeof name !== "string" || !scope.test(name) || seen.has(name.toLowerCase())) invalid();
      seen.add(name.toLowerCase());
    }
    if (group.item_type_from !== undefined && (typeof group.item_type_from !== "string" || !input.test(group.item_type_from) ||
        !group.any_of.some(name => typeof name === "string" && name.startsWith(schema.item_placeholder)))) invalid();
    if (group.when !== undefined && !condition(group.when)) invalid();
    Object.freeze(group.when);
    Object.freeze(group.any_of);
    Object.freeze(group);
  }
  Object.freeze(value.all_of);
  return Object.freeze(value) as DelegatedScopes;
}

async function permissionFor(read: CorpusReader, entry: CatalogEntry): Promise<CatalogEntry> {
  if (entry.retired) return entry;
  let text: string;
  try { text = await read(corpusFile(entry.id, shared.corpus.documents.execution_identity), shared.limits.contract_max_bytes); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === shared.files.missing_file_code) invalid();
    throw error;
  }
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return invalid(); }
  if (!isObject(doc) || !closed(doc, schema.identity_keys) || doc.document !== schema.document ||
      doc.plane !== entry.plane || doc.spotultra_id !== entry.reference_id ||
      doc.operation !== entry.operation || doc.execution_identity !== entry.execution_identity) invalid();
  const scopes = declaration(doc.delegated_scopes);
  if ((entry.execution_identity === scopeKinds.application_only) !== (scopes.kind === scopeKinds.application_only)) invalid();
  return { ...entry, delegated_scopes: scopes };
}

export async function loadPermissions(read: CorpusReader, entries: CatalogEntry[]): Promise<CatalogEntry[]> {
  return mapBounded(entries, catalogConfig.limits.read_concurrency, entry => permissionFor(read, entry));
}
