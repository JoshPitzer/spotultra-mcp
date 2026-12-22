import { valueMeets, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { errors, queryError } from "../shared/errors.js";
import { resultsConfig } from "./config.js";
import type { ResultStore, SavedResult, SavedTable } from "./store.js";

const { default_rows: defaultRows, first_table: firstTable, reply } = resultsConfig;

interface ColumnCondition {
  readonly column: string;
  readonly equals?: string | number | boolean | null;
  readonly contains?: string;
}

export interface ViewRequest {
  readonly table?: number;
  readonly select?: readonly string[];
  readonly where?: readonly ColumnCondition[];
  readonly offset?: number;
  readonly limit?: number;
}

function positions(table: SavedTable, name: string): readonly number[] {
  const found = table.columns.flatMap((column, index) => column === name ? [index] : []);
  if (found.length === 0) throw queryError(errors.column_unknown, [name], { [reply.columns]: [...table.columns] });
  return found;
}

function chosen(result: SavedResult, request: ViewRequest): SavedTable | undefined {
  const table = result.tables[(request.table ?? firstTable) - firstTable];
  if (table === undefined && request.table !== undefined) throw queryError(errors.table_unknown, [String(request.table)], { [reply.tables]: result.tables.length });
  return table;
}

function tableList(result: SavedResult): JsonObject {
  if (result.tables.length <= 1) return {};
  const cut = result.tables.some((table) => table.may_be_cut);
  return { [reply.tables]: {
    [reply.columns]: [reply.table, reply.total, ...(cut ? [reply.may_be_cut] : [])],
    [reply.rows]: result.tables.map((table, index) => [index + firstTable, table.total, ...(cut ? [table.may_be_cut || null] : [])]),
  } };
}

export async function viewResult(store: Pick<ResultStore, "scan">, result: SavedResult, request: ViewRequest, signal?: AbortSignal): Promise<JsonObject> {
  const table = chosen(result, request);
  if (table === undefined) return { [reply.columns]: [], [reply.rows]: [] };
  const shown = request.select?.flatMap((name) => positions(table, name)) ?? table.columns.map((_name, index) => index);
  const tests = (request.where ?? []).map((condition) => ({ at: positions(table, condition.column), condition }));
  const offset = request.offset ?? 0;
  const end = offset + (request.limit ?? defaultRows);
  const rows: JsonValue[][] = [];
  let matched = 0;
  await store.scan(table, (records) => {
    for (const record of records) {
      if (!tests.every((test) => test.at.some((index) => valueMeets(record[index], test.condition)))) continue;
      if (matched >= offset && matched < end) rows.push(shown.map((index) => record[index]!));
      matched += 1;
    }
  }, signal);
  return {
    [reply.result]: result.handle,
    [reply.columns]: shown.map((index) => table.columns[index]!),
    ...(table.types === undefined ? {} : { [reply.types]: shown.map((index) => table.types![index]!) }),
    [reply.rows]: rows,
    [reply.total]: table.total,
    ...(request.where === undefined ? {} : { [reply.matched]: matched }),
    ...(end < matched ? { [reply.next_offset]: end } : {}),
    ...(table.may_be_cut ? { [reply.may_be_cut]: true } : {}),
    ...tableList(result),
  };
}
