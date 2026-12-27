import { basename, join, resolve } from "node:path";

export type DataState = "ready" | "not_set_up" | "missing" | "not_created" | "record_invalid";

export interface DataLayoutSettings {
  readonly directory: string;
  readonly user_directory: string;
  readonly servers_directory: string;
  readonly downloads_directory: string;
  readonly files_directory: string;
  readonly corpus_directory: string;
  readonly catalog_directory: string;
  readonly runs_directory: string;
  readonly endpoints_directory: string;
  readonly spool_directory: string;
  readonly tenant_file: string;
  readonly tenant_key: string;
}

export interface DataMessages {
  readonly home_required: string;
  readonly location_required: string;
  readonly location_reasons: Readonly<Record<"home_synced" | "record_invalid" | "no_target", string>>;
  readonly not_directory: string;
  readonly broken_link: string;
  readonly failed: string;
  readonly reasons: Readonly<Record<string, string>>;
  readonly record_invalid: string;
  readonly recorded_source: string;
  readonly default_source: string;
  readonly status: Readonly<Record<Exclude<DataState, "record_invalid">, string>>;
}

export function dataRootFor(chosen: string, settings: DataLayoutSettings): string {
  const path = resolve(chosen);
  return basename(path) === settings.directory ? path : join(path, settings.directory);
}
