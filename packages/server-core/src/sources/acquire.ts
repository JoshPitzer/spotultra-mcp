import { sourcesConfig } from "./config.js";

export type SourceReader = (relativePath: string, maxBytes: number) => Promise<string>;

export type SourceAcquisition =
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly content?: string }
  | { readonly kind: "parsed"; readonly content: string; readonly value: unknown };

const { layout } = sourcesConfig;

export async function acquireSource(read: SourceReader, file: string, maxBytes: number): Promise<SourceAcquisition> {
  let content: string;
  try { content = await read(file, maxBytes); }
  catch (error) {
    return { kind: error instanceof Error && (error as NodeJS.ErrnoException).code === layout.missing_file_code ? "missing" : "unreadable" };
  }
  try { return { kind: "parsed", content, value: JSON.parse(content) as unknown }; }
  catch { return { kind: "unreadable", content }; }
}
