import { pattern, type JsonValue } from "@spotultra/server-core";
import { ResultUnread } from "../shared/errors.js";
import { blockTexts, holdsBlock } from "./blocks.js";
import { tablesConfig } from "./config.js";
import type { CsvFormat, Table } from "./types.js";

const { csv, unread } = tablesConfig;

function closingQuote(text: string, start: number): number {
  let at = text.indexOf(csv.quote, start);
  while (at >= 0 && text.startsWith(csv.escaped_quote, at)) at = text.indexOf(csv.quote, at + csv.escaped_quote.length);
  if (at < 0) throw new ResultUnread(unread.csv);
  return at;
}

export function csvRecords(text: string): readonly (readonly string[])[] {
  const ends = pattern(csv.end);
  const records: string[][] = [];
  let record: string[] = [];
  let at = 0;
  while (at < text.length || record.length > 0) {
    const quoted = text.startsWith(csv.quote, at);
    const start = quoted ? at + csv.quote.length : at;
    const closed = quoted ? closingQuote(text, start) : undefined;
    ends.lastIndex = closed === undefined ? start : closed + csv.quote.length;
    const from = ends.lastIndex;
    const end = ends.exec(text);
    const stop = end?.index ?? text.length;
    if (closed !== undefined && stop !== from) throw new ResultUnread(unread.csv);
    record.push(closed === undefined ? text.slice(start, stop) : text.slice(start, closed).replaceAll(csv.escaped_quote, csv.quote));
    at = stop + (end?.[0].length ?? 0);
    if (end?.[0] === csv.separator) continue;
    records.push(record);
    record = [];
  }
  return records;
}

function hasResult(columns: readonly string[] | undefined, rows: readonly unknown[]): columns is readonly string[] {
  return columns !== undefined && (rows.length > 0 || columns.length > 1 || columns[0] !== "");
}

export function csvTables(content: JsonValue, format: CsvFormat, rowLimit?: number): readonly Table[] {
  if (!holdsBlock(content, format.block)) return [];
  const [text] = blockTexts(content, format.block);
  if (text === undefined) throw new ResultUnread(unread.content);
  const [columns, ...rows] = csvRecords(text);
  if (!hasResult(columns, rows)) return [];
  if (rows.some((row) => row.length !== columns.length)) throw new ResultUnread(unread.csv);
  return [{ columns, rows, may_be_cut: rows.length === rowLimit }];
}
