import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import type { CsvFormat, RecordsFormat, ResultFormat, TablesFormat } from "../tables/types.js";
import { languagesConfig } from "./config.js";

const { problems } = languagesConfig;

function misshapen(): never {
  refuse(errors.languages_invalid, problems.shape);
}

export function object(value: JsonValue | undefined): JsonObject {
  return isObject(value) ? value : misshapen();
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
  const { kind, ordinal, result } = object(value);
  return { kind: text(kind), ordinal: text(ordinal), result: text(result) };
}

const formats: ReadonlyMap<string, (source: JsonObject) => ResultFormat> = new Map(Object.entries({
  csv: (source: JsonObject): CsvFormat => ({ block: texts(source.block) }),
  tables: (source: JsonObject): TablesFormat => ({
    tables: texts(source.tables), columns: text(source.columns), column_name: text(source.column_name), column_type: text(source.column_type), rows: text(source.rows),
    ...(source.block === undefined ? {} : { block: texts(source.block) }), ...(source.error === undefined ? {} : { error: texts(source.error) }),
    ...(source.errors === undefined ? {} : { errors: text(source.errors) }), ...(source.contents === undefined ? {} : { contents: contents(source.contents) }),
  }),
  records: (source: JsonObject): RecordsFormat => ({
    results: texts(source.results), tables: texts(source.tables), rows: text(source.rows), failure: text(source.failure), failure_code: text(source.failure_code), cut_codes: texts(source.cut_codes),
  }),
}));

export function resultFormat(value: JsonValue | undefined): ResultFormat {
  const source = object(value);
  const read = formats.get(text(source.format));
  return read === undefined ? misshapen() : read(source);
}
