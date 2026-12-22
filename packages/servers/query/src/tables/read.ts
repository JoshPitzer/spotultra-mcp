import type { JsonValue } from "@spotultra/server-core";
import { blockTexts } from "./blocks.js";
import { tablesConfig } from "./config.js";
import { csvTables } from "./csv.js";
import { errorText, jsonTables } from "./json-tables.js";
import { recordTables } from "./records.js";
import type { ResultFormat, Table } from "./types.js";

export function readTables(content: JsonValue, format: ResultFormat, rowLimit?: number): readonly Table[] {
  if ("results" in format) return recordTables(content, format);
  return "tables" in format ? jsonTables(content, format, rowLimit) : csvTables(content, format, rowLimit);
}

export function serviceErrorText(content: JsonValue, format: ResultFormat): string {
  const texts = blockTexts(content, [tablesConfig.text_member]).map((text) => errorText(text, "error" in format ? format.error : undefined));
  return texts.length === 0 ? JSON.stringify(content) : texts.join(tablesConfig.text_separator);
}
