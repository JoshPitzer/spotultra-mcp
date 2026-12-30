import type { CorpusReader } from "../catalog/reader.js";
import { shared } from "../shared/config.js";

type SourceAcquisition =
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly content?: string }
  | { readonly kind: "parsed"; readonly content: string; readonly value: unknown };

export async function acquireSource(read: CorpusReader, file: string, maxBytes: number): Promise<SourceAcquisition> {
  let content: string;
  try { content = await read(file, maxBytes); }
  catch (error) {
    return { kind: error instanceof Error && (error as NodeJS.ErrnoException).code === shared.files.missing_file_code ? "missing" : "unreadable" };
  }
  try { return { kind: "parsed", content, value: JSON.parse(content) as unknown }; }
  catch { return { kind: "unreadable", content }; }
}
