import { createDownloadWriter, createSavedResultStore, scanCollection, shared, type DownloadedFile, type InvocationContext, type JsonValue } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import type { Table } from "../tables/types.js";
import { resultsConfig } from "./config.js";

export interface SavedTable extends Omit<Table, "rows"> {
  readonly file: DownloadedFile;
  readonly total: number;
}

export interface SavedResult {
  readonly handle: string;
  readonly tables: readonly SavedTable[];
}

export interface ResultStore {
  save(language: string, tables: readonly Table[], context: InvocationContext, signal?: AbortSignal): Promise<SavedResult>;
  find(handle: string, context: InvocationContext): SavedResult | undefined;
  scan(table: SavedTable, visit: (rows: readonly (readonly JsonValue[])[]) => void, signal?: AbortSignal): Promise<void>;
  close(): void;
}

export function createResultStore(root: string): ResultStore {
  const downloads = createDownloadWriter(root);
  const handles = createSavedResultStore<readonly SavedTable[]>({});
  async function saved(language: string, table: Table, index: number, signal?: AbortSignal): Promise<SavedTable> {
    const { columns, types, rows, may_be_cut } = table;
    const header = { columns, ...(types === undefined ? {} : { types }) };
    const content = Buffer.from(JSON.stringify({ ...header, [resultsConfig.rows_member]: rows }), shared.text.encoding as BufferEncoding);
    const file = await downloads.write({ body: new Blob([content]).stream(), plane: language, number: String(index + resultsConfig.first_table), filenames: [resultsConfig.file_name], media_type: shared.http.media_types.json }, signal);
    return { ...header, may_be_cut, file, total: rows.length };
  }
  return Object.freeze({
    async save(language: string, tables: readonly Table[], context: InvocationContext, signal?: AbortSignal) {
      const listed = await Promise.all(tables.map((table, index) => saved(language, table, index, signal)));
      return { handle: handles.issue(listed, context), tables: listed };
    },
    find(handle: string, context: InvocationContext) {
      const tables = handles.read(handle, context);
      return tables === undefined ? undefined : { handle, tables };
    },
    async scan(table: SavedTable, visit: (rows: readonly (readonly JsonValue[])[]) => void, signal?: AbortSignal) {
      const collection = { members: [resultsConfig.rows_member], prefix: "" };
      let body: unknown;
      try { body = await scanCollection({ input: { downloads, limits: {} } }, table.file, collection, (_body, rows) => visit(rows as readonly (readonly JsonValue[])[]), signal); }
      catch (error) { if (signal?.aborted) throw error; }
      if (body === undefined) refuse(errors.result_unread, resultsConfig.file_unread);
    },
    close: () => handles.close(),
  });
}
