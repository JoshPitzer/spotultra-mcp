import { isObject, type JsonValue } from "@spotultra/server-core";

export type FileEvidence = { readonly file: string; readonly bytes?: JsonValue; readonly sha256: string };

export function filesIn(value: unknown): FileEvidence[] {
  const found: FileEvidence[] = [];
  collectFiles(value, found);
  return found;
}

function collectFiles(value: unknown, found: FileEvidence[]): void {
  if (Array.isArray(value)) { for (const entry of value) collectFiles(entry, found); return; }
  if (!isObject(value)) return;
  if (typeof value.file === "string" && typeof value.file_sha256 === "string") { found.push({ file: value.file, ...(value.file_bytes === undefined ? {} : { bytes: value.file_bytes }), sha256: value.file_sha256 }); return; }
  for (const entry of Object.values(value)) collectFiles(entry, found);
}
