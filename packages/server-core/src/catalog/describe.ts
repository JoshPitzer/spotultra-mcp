import type { JsonObject } from "../shared/json.js";
import { shared } from "../shared/config.js";
import type { CorpusReader } from "./reader.js";
import { catalogSummary } from "./search.js";
import type { CatalogEntry } from "./types.js";

export async function describeEntry(entry: CatalogEntry, readText: CorpusReader): Promise<JsonObject> {
  if (entry.retired !== undefined) return { ...catalogSummary(entry), documents: { ...entry.documents } };
  const contract = JSON.parse(await readText(entry.contract_path, shared.limits.contract_max_bytes)) as JsonObject;
  return { ...catalogSummary(entry), contract, ...(entry.delegated_scopes ? { delegated_scopes: entry.delegated_scopes as JsonObject } : {}), documents: { ...entry.documents } };
}
