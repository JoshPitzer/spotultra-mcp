import type { CatalogEntry, JsonObject } from "@spotultra/server-core";
import type { ResultFormat } from "../tables/types.js";

export interface Remedy {
  readonly text: RegExp;
  readonly operation: CatalogEntry;
  readonly reason: string;
}

interface RouteTarget {
  readonly when?: RegExp;
  readonly input: JsonObject;
  readonly row_limit?: number;
  readonly result: ResultFormat;
  readonly remedies: readonly Remedy[];
}

export interface Rejection {
  readonly codes: readonly number[];
  readonly text: RegExp;
}

export interface ToolRoute extends RouteTarget {
  readonly tool: { readonly server: string; readonly name: string; readonly effect: string; readonly rejection?: Rejection };
}

export interface OperationRoute extends RouteTarget {
  readonly operation: CatalogEntry;
}

export type Route = ToolRoute | OperationRoute;

export interface Lookup {
  readonly operation: CatalogEntry;
  readonly input: JsonObject;
  readonly returns: Readonly<Record<string, readonly string[]>>;
}

export interface Language {
  readonly lookup?: Lookup;
  readonly routes: readonly Route[];
}
