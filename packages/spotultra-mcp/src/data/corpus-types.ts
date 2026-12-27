import type { JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration, CorpusSettings } from "../configuration/types.js";

interface CorpusInspection {
  readonly valid: boolean;
  readonly operations_usable: boolean;
  readonly operations: number;
  readonly value_sources: JsonObject;
  readonly in_kind?: JsonObject;
  readonly problem?: string;
}

export interface CorpusRevision {
  readonly operations: readonly string[];
  readonly retired: readonly string[];
}

interface CorpusChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly retired: readonly string[];
}

export interface CorpusInspector {
  inspect(root: string): Promise<CorpusInspection>;
  revision(root: string): Promise<CorpusRevision>;
  change(before: CorpusRevision, after: CorpusRevision, paths: readonly string[]): CorpusChange;
}

export interface CorpusMaintenanceInput {
  readonly configuration: ApplicationConfiguration;
  readonly program: string;
  readonly inspector: CorpusInspector;
}

export interface CorpusSetupInput {
  readonly data_root: string;
  readonly directory: string;
  readonly version?: string;
  readonly update: boolean;
  readonly program: string;
  readonly settings: CorpusSettings;
  readonly inspector: CorpusInspector;
}

export type CorpusFailureReason = "timeout" | "access" | "network" | "other";
export type CorpusRetrievalCode = "retrieve_failed" | "fetch_failed" | "check_failed";
export type CorpusValues = Readonly<Record<string, string>>;
export type CorpusFiles = Readonly<Record<string, string>>;

export interface CorpusPackage {
  resolve(requested: string): Promise<string | undefined>;
  download(version: string, directory: string): Promise<string>;
}

export interface CorpusRetrieval {
  resolve(settings: CorpusSettings, code: CorpusRetrievalCode, values: CorpusValues, requested: string): Promise<string>;
  download(settings: CorpusSettings, code: CorpusRetrievalCode, values: CorpusValues, version: string, directory: string): Promise<string>;
}

export interface CorpusInstallRecord {
  readonly requested: string;
  readonly checked: string;
  readonly available: string;
  readonly files: CorpusFiles;
}

export interface CorpusRecords {
  version(root: string): Promise<string | undefined>;
  read(root: string): Promise<CorpusInstallRecord | undefined>;
  write(root: string, record: CorpusInstallRecord): Promise<void>;
}

export type CorpusInstallation =
  | ({ readonly kind: "managed"; readonly version: string } & Omit<CorpusInstallRecord, "files">)
  | { readonly kind: "unmanaged" };

interface CheckResult {
  readonly path: string;
  readonly installed: string;
  readonly available: string;
}

export type CorpusResult =
  | { readonly kind: "installed"; readonly version: string; readonly operations: number }
  | { readonly kind: "current"; readonly version: string }
  | { readonly kind: "updated"; readonly version: string; readonly previous: string; readonly changes: JsonObject }
  | { readonly kind: "left_alone"; readonly path: string }
  | { readonly kind: "not_installed"; readonly path: string | null }
  | { readonly kind: "not_managed"; readonly path: string; readonly source: NonNullable<ApplicationConfiguration["corpus_source"]> }
  | ({ readonly kind: "up_to_date" } & CheckResult)
  | ({ readonly kind: "update_available"; readonly applicable: boolean; readonly changes: JsonObject } & CheckResult);

export interface CorpusOutcome {
  readonly result: CorpusResult;
  readonly path?: string;
}

export type CorpusStatusSnapshot =
  | { readonly present: false }
  | { readonly present: true; readonly inspection: CorpusInspection; readonly installation: CorpusInstallation };
