import { requestsConfig } from "./config.js";
import { contractsConfig } from "../contracts/config.js";
import { SCALAR_TYPES, type JsonScalar } from "../contracts/index.js";
import { scalarMatches } from "../contracts/schema/scalar.js";
import { isJsonScalar, isNonblankString, isPlainJsonArray, isPlainJsonObject, ownKeys, readOwnDataValue } from "../contracts/validation/json.js";
import { shared } from "../shared/config.js";
import type { JsonObject } from "../shared/json.js";

const MEMBERS = shared.corpus.enum_members;
const ENTRY = shared.corpus.enum_deprecated_value;
const ENTRY_KEYS: ReadonlySet<string> = new Set(Object.values(ENTRY));
const REASON_MAX_CHARACTERS = requestsConfig.enums.deprecated_reason_max_characters;

export interface EnumDeprecation {
  readonly value: JsonScalar;
  readonly reason: string;
  readonly replacement?: JsonScalar;
}

export interface CorpusEnum {
  readonly type: string;
  readonly closed: boolean;
  readonly values: readonly JsonScalar[];
  readonly deprecated_values: readonly EnumDeprecation[];
}

export interface EnumChoices {
  readonly values: readonly JsonScalar[];
  readonly deprecated_values?: readonly EnumDeprecation[];
}

export function readCorpusEnum(document: unknown, id: number): CorpusEnum | undefined {
  if (!isPlainJsonObject(document)) return undefined;
  const type = readOwnDataValue(document, MEMBERS.type).value;
  const closed = readOwnDataValue(document, MEMBERS.closed).value;
  const values = readOwnDataValue(document, MEMBERS.values).value;
  if (readOwnDataValue(document, MEMBERS.id).value !== id || typeof type !== "string" || !SCALAR_TYPES.has(type) || typeof closed !== "boolean" || !Array.isArray(values) || !values.every(isJsonScalar)) return undefined;
  const deprecated = readDeprecations(readOwnDataValue(document, MEMBERS.deprecated_values), type, values as readonly JsonScalar[]);
  if (deprecated === undefined) return undefined;
  return Object.freeze({ type, closed, values: Object.freeze([...values as readonly JsonScalar[]]), deprecated_values: deprecated });
}

export async function loadCorpusEnum(read: (relativePath: string, maxBytes: number) => Promise<string>, id: number, maxBytes: number): Promise<CorpusEnum | undefined> {
  const path = [shared.corpus.enum_directory, String(id), shared.corpus.enum_document].join(shared.paths.separator);
  return readCorpusEnum(JSON.parse(await read(path, maxBytes)), id);
}

export function enumRefs(document: unknown): readonly number[] {
  const refs = new Set<number>();
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) collect(item); return; }
    if (!isPlainJsonObject(value)) return;
    const reference = readOwnDataValue(value, contractsConfig.keys.enum_ref).value;
    if (typeof reference === "number") refs.add(reference);
    for (const item of Object.values(value)) collect(item);
  };
  collect(document);
  return Object.freeze([...refs]);
}

export function acceptedValues(document: CorpusEnum): readonly JsonScalar[] {
  return Object.freeze([...document.values, ...document.deprecated_values.map((entry) => entry.value)]);
}

export function enumChoices(document: CorpusEnum): EnumChoices {
  return document.deprecated_values.length === 0 ? { values: document.values } : { values: document.values, deprecated_values: document.deprecated_values };
}

export function enumChoicesView(choices: EnumChoices): JsonObject {
  return { values: [...choices.values], ...(choices.deprecated_values === undefined ? {} : { deprecated_values: choices.deprecated_values.map((entry) => ({ ...entry }) as JsonObject) }) };
}

function readDeprecations(raw: { readonly present: boolean; readonly value: unknown }, type: string, values: readonly JsonScalar[]): readonly EnumDeprecation[] | undefined {
  if (!raw.present) return Object.freeze([]);
  if (!isPlainJsonArray(raw.value) || raw.value.length === 0) return undefined;
  const seen = new Set<JsonScalar>();
  const entries: EnumDeprecation[] = [];
  for (const entry of raw.value) {
    if (!isPlainJsonObject(entry) || !ownKeys(entry).every((key) => ENTRY_KEYS.has(key))) return undefined;
    const value = readOwnDataValue(entry, ENTRY.value);
    const reason = readOwnDataValue(entry, ENTRY.reason).value;
    const replacement = readOwnDataValue(entry, ENTRY.replacement);
    if (!value.present || !scalarMatches(type, value.value) || values.includes(value.value as JsonScalar) || seen.has(value.value as JsonScalar)) return undefined;
    if (!isNonblankString(reason) || Array.from(reason).length > REASON_MAX_CHARACTERS) return undefined;
    if (replacement.present && !values.includes(replacement.value as JsonScalar)) return undefined;
    seen.add(value.value as JsonScalar);
    entries.push(Object.freeze({ ...entry }) as unknown as EnumDeprecation);
  }
  return Object.freeze(entries);
}
