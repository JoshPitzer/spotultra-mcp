import type { DelegatedScopes } from "../shared/permissions.js";
import type { LongRunningPolicy } from "../lifecycle/index.js";
import type { JsonObject, JsonValue } from "../shared/json.js";
import type { DeprecatedView } from "./deprecated.js";
import type { RetiredView } from "./retired.js";

export type CatalogEffect = "read" | "write";

export type FixedQueryValue = string | number | boolean;

export interface CatalogEntry {
  readonly delegated_scopes?: DelegatedScopes;
  readonly long_running?: { readonly result_status?: number };
  readonly lifecycle_tracking?: true;
  readonly id: string;
  readonly provider: string;
  readonly plane: string;
  readonly reference_id: string;
  readonly domain: string;
  readonly area: string;
  readonly action: string;
  readonly capability: string;
  readonly operation: string;
  readonly method: string;
  readonly path: string;
  readonly host: string;
  readonly effect: CatalogEffect;
  readonly execution_identity: string;
  readonly contract_path: string;
  readonly contract_sha256: string;
  readonly fixed_query: Readonly<Record<string, FixedQueryValue>>;
  readonly selector?: JsonObject;
  readonly summary: string;
  readonly note?: string;
  readonly documents: Readonly<Record<string, string>>;
  readonly retired?: RetiredView;
  readonly deprecated?: DeprecatedView;
}

export interface CatalogFilters {
  readonly provider?: string;
  readonly domain?: string;
  readonly area?: string;
  readonly effect?: string;
  readonly method?: string;
  readonly path?: string;
}

export interface OperationCatalog {
  readonly longRunning?: LongRunningPolicy;
  search(dimensions?: JsonValue, offset?: number, limit?: number, filters?: CatalogFilters): Promise<JsonObject>;
  hierarchy(filters: CatalogFilters): JsonObject;
  describe(id: string): Promise<JsonObject>;
  entry(id: string): CatalogEntry;
  resolve(reference: string): string;
  readText(relativePath: string, maxBytes: number): Promise<string>;
  list(): readonly CatalogEntry[];
}
