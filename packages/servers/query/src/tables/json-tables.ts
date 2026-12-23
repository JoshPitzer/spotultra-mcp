import { isObject, pattern, valueAt, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { ResultUnread, StatementRejected } from "../shared/errors.js";
import { blockTexts, parsedText } from "./blocks.js";
import { tablesConfig } from "./config.js";
import type { Table, TablesFormat } from "./types.js";

const { unread } = tablesConfig;
const firstLine = pattern(tablesConfig.first_line);

export function errorText(text: string, path: readonly string[] | undefined): string {
  const stated = path === undefined ? undefined : valueAt(parsedText(text), path);
  return typeof stated === "string" ? stated : text;
}

function documentOf(content: JsonValue, format: TablesFormat): JsonValue {
  if (format.block === undefined) return content;
  const texts = blockTexts(content, format.block);
  const found = texts.map(parsedText).find((document) => Array.isArray(valueAt(document, format.tables)));
  if (found !== undefined) return found;
  const [text] = texts;
  if (text === undefined) throw new ResultUnread(unread.content);
  throw new StatementRejected(errorText(text, format.error));
}

function refuseExceptions(holder: JsonValue, member: string): void {
  if (!isObject(holder) || !Object.hasOwn(holder, member)) return;
  const stated = holder[member];
  const exceptions = Array.isArray(stated) ? stated : [stated];
  if (exceptions.length === 0) return;
  const [exception] = exceptions;
  throw new StatementRejected(firstLine.exec(typeof exception === "string" ? exception : JSON.stringify(exception))?.[0]);
}

function rowsIn(table: JsonObject, format: TablesFormat): readonly (readonly JsonValue[])[] {
  const rows = table[format.rows];
  if (!Array.isArray(rows)) throw new ResultUnread(unread.table);
  return rows.map((row) => {
    if (format.errors !== undefined) refuseExceptions(row, format.errors);
    if (!Array.isArray(row)) throw new ResultUnread(unread.table);
    return row;
  });
}

function tableOf(value: JsonValue, format: TablesFormat, rowLimit?: number): Table {
  const listed = isObject(value) ? value[format.columns] : undefined;
  if (!isObject(value) || !Array.isArray(listed)) throw new ResultUnread(unread.table);
  const columns = listed.map((column) => valueAt(column, [format.column_name])).filter((name) => typeof name === "string");
  const types = listed.map((column) => valueAt(column, [format.column_type])).filter((type) => typeof type === "string");
  const rows = rowsIn(value, format);
  if (columns.length !== listed.length || rows.some((row) => row.length !== columns.length)) throw new ResultUnread(unread.table);
  return { columns, ...(types.length === columns.length ? { types } : {}), rows, may_be_cut: rows.length === rowLimit };
}

function results(tables: readonly Table[], contents: NonNullable<TablesFormat["contents"]>): readonly Table[] {
  const listing = tables.at(-1);
  const kind = listing?.columns.indexOf(contents.kind) ?? -1;
  const ordinal = listing?.columns.indexOf(contents.ordinal) ?? -1;
  if (listing === undefined || kind < 0 || ordinal < 0) return tables;
  return listing.rows.filter((row) => row[kind] === contents.result).map((row) => {
    const table = tables[Number(row[ordinal])];
    if (table === undefined) throw new ResultUnread(unread.contents);
    return table;
  });
}

export function jsonTables(content: JsonValue, format: TablesFormat, rowLimit?: number): readonly Table[] {
  const document = documentOf(content, format);
  if (format.errors !== undefined) refuseExceptions(document, format.errors);
  const listed = valueAt(document, format.tables);
  if (!Array.isArray(listed)) throw new ResultUnread(unread.document);
  const tables = listed.map((table: JsonValue) => tableOf(table, format, rowLimit));
  return format.contents === undefined ? tables : results(tables, format.contents);
}
