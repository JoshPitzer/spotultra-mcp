import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";

const downloads = executionConfig.downloads;
const extended = pattern(downloads.extended_filename);
const plain = pattern(downloads.plain_filename);
const quotedEscape = pattern(downloads.quoted_escape);

function decoded(value: string): string | undefined {
  try { return decodeURIComponent(value.trim()); }
  catch { return undefined; }
}

export function dispositionFilename(headers: Readonly<Record<string, string>>): string | undefined {
  const value = headers[downloads.disposition_header];
  if (value === undefined) return undefined;
  const encoded = extended.exec(value)?.[1];
  const fromExtended = encoded === undefined ? undefined : decoded(encoded);
  if (fromExtended) return fromExtended;
  const match = plain.exec(value);
  if (!match) return undefined;
  const quoted = match[1];
  return quoted === undefined ? match[2]?.trim() : quoted.replace(quotedEscape, downloads.quoted_escape_replacement);
}
