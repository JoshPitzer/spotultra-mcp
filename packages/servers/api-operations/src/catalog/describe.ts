import type { JsonObject } from "../shared/json.js";
import { shared } from "../shared/config.js";
import type { CorpusReader } from "./reader.js";
import { catalogSummary } from "./search.js";
import type { CatalogEntry } from "./types.js";

export async function describeEntry(entry: CatalogEntry, readText: CorpusReader): Promise<JsonObject> {
  const contract = JSON.parse(await readText(entry.contract_path, shared.limits.contract_max_bytes)) as JsonObject;
  return { ...catalogSummary(entry), contract, documents: { ...entry.documents } };
}
