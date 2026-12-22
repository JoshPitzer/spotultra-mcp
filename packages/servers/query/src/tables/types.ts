import type { JsonValue } from "@spotultra/server-core";

export interface Table {
  readonly columns: readonly string[];
  readonly types?: readonly string[];
  readonly rows: readonly (readonly JsonValue[])[];
  readonly may_be_cut: boolean;
}

export interface CsvFormat {
  readonly block: readonly string[];
}

export interface TablesFormat {
  readonly block?: readonly string[];
  readonly tables: readonly string[];
  readonly columns: string;
  readonly column_name: string;
  readonly column_type: string;
  readonly rows: string;
  readonly error?: readonly string[];
  readonly errors?: string;
  readonly contents?: { readonly kind: string; readonly ordinal: string; readonly result: string };
}

export interface RecordsFormat {
  readonly results: readonly string[];
  readonly tables: readonly string[];
  readonly rows: string;
  readonly failure: string;
  readonly failure_code: string;
  readonly cut_codes: readonly string[];
}

export type ResultFormat = CsvFormat | TablesFormat | RecordsFormat;
