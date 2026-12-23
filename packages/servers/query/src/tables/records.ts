import { isObject, valueAt, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { ResultUnread, ServiceFailure } from "../shared/errors.js";
import { tablesConfig } from "./config.js";
import type { RecordsFormat, Table } from "./types.js";

const { unread } = tablesConfig;

function refuseFailure(holder: JsonValue, { failure }: RecordsFormat): void {
  if ((valueAt(holder, [failure]) ?? null) !== null) throw new ServiceFailure(holder);
}

function wasCut(result: JsonValue, { failure, failure_code: code, cut_codes: codes }: RecordsFormat): boolean {
  const stated = valueAt(result, [failure, code]);
  return typeof stated === "string" && codes.includes(stated);
}

function cells(row: JsonObject, columns: readonly string[]): readonly JsonValue[] {
  if (Object.keys(row).length !== columns.length) throw new ResultUnread(unread.table);
  return columns.map((column) => {
    if (!Object.hasOwn(row, column)) throw new ResultUnread(unread.table);
    return row[column]!;
  });
}

function tableOf(value: JsonValue, format: RecordsFormat, cut: boolean): Table {
  refuseFailure(value, format);
  const rows = valueAt(value, [format.rows]);
  if (!Array.isArray(rows) || !rows.every(isObject)) throw new ResultUnread(unread.table);
  const columns = Object.keys(rows[0] ?? {});
  return { columns, rows: rows.map((row) => cells(row, columns)), may_be_cut: cut };
}

function listed(value: JsonValue, path: readonly string[]): readonly JsonValue[] {
  const found = valueAt(value, path);
  if (!Array.isArray(found) || found.length === 0) throw new ResultUnread(unread.document);
  return found as JsonValue[];
}

export function recordTables(document: JsonValue, format: RecordsFormat): readonly Table[] {
  refuseFailure(document, format);
  return listed(document, format.results).flatMap((result) => {
    const cut = wasCut(result, format);
    if (!cut) refuseFailure(result, format);
    return listed(result, format.tables).map((table) => tableOf(table, format, cut));
  });
}
