import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import type { CsvFormat, RecordsFormat, ResultFormat, TablesFormat } from "../tables/types.js";
import { languagesConfig } from "./config.js";

const { formats: names, members, problems } = languagesConfig;

function misshapen(): never {
  refuse(errors.languages_invalid, problems.shape);
}

export function object(value: JsonValue | undefined): JsonObject {
  return isObject(value) ? value : misshapen();
}

export function closed(value: JsonValue | undefined, known: readonly string[]): JsonObject {
  const source = object(value);
  return Object.keys(source).every((name) => known.includes(name)) ? source : misshapen();
}

export function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : misshapen();
}

export function texts(value: JsonValue | undefined): readonly string[] {
  return Array.isArray(value) && value.length > 0 ? value.map(text) : misshapen();
}

export function list(value: JsonValue | undefined): readonly JsonValue[] {
  return Array.isArray(value) ? value : misshapen();
}

export function integer(value: JsonValue | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : misshapen();
}

export function count(value: JsonValue | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : misshapen();
}

function contents(value: JsonValue | undefined): NonNullable<TablesFormat["contents"]> {
  const { kind, ordinal, result } = closed(value, members.contents);
  return { kind: text(kind), ordinal: text(ordinal), result: text(result) };
}

interface FormatReader {
  readonly members: readonly string[];
  read(source: JsonObject): ResultFormat;
}

const formats: ReadonlyMap<string, FormatReader> = new Map<string, FormatReader>([
  [names.csv, { members: members.formats.csv, read: (source): CsvFormat => ({ block: texts(source.block) }) }],
  [names.tables, { members: members.formats.tables, read: (source): TablesFormat => ({
    tables: texts(source.tables), columns: text(source.columns), column_name: text(source.column_name), column_type: text(source.column_type), rows: text(source.rows),
    ...(source.block === undefined ? {} : { block: texts(source.block) }), ...(source.error === undefined ? {} : { error: texts(source.error) }),
    ...(source.errors === undefined ? {} : { errors: text(source.errors) }), ...(source.contents === undefined ? {} : { contents: contents(source.contents) }),
  }) }],
  [names.records, { members: members.formats.records, read: (source): RecordsFormat => ({
    results: texts(source.results), tables: texts(source.tables), rows: text(source.rows), failure: text(source.failure), failure_code: text(source.failure_code), cut_codes: texts(source.cut_codes),
  }) }],
]);

export function resultFormat(value: JsonValue | undefined): ResultFormat {
  const source = object(value);
  const format = formats.get(text(source.format));
  return format === undefined ? misshapen() : format.read(closed(source, format.members));
}
