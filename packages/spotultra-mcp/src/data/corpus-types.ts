import type { JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration, CorpusSettings } from "../configuration/types.js";

export interface CorpusInspection {
  readonly valid: boolean;
  readonly operations_usable: boolean;
  readonly operations: number;
  readonly value_sources: JsonObject;
  readonly in_kind?: JsonObject;
  readonly capability_gaps?: JsonObject;
  readonly problem?: string;
}

export interface CorpusRevision {
  readonly operations: readonly string[];
  readonly retired: readonly string[];
}

export interface CorpusChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly retired: readonly string[];
}

export interface CorpusInspector {
  readonly index_file: string;
  content(root: string): Promise<readonly string[]>;
  inspect(root: string): Promise<CorpusInspection>;
  revision(read: (path: string) => Promise<string>): Promise<CorpusRevision>;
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
  readonly repository?: string;
  readonly repository_explicit: boolean;
  readonly ref?: string;
  readonly update: boolean;
  readonly program: string;
  readonly settings: CorpusSettings;
  readonly inspector: CorpusInspector;
}

export type CorpusGitFailureReason = "timeout" | "access" | "network" | "other";

export type CorpusValues = Readonly<Record<string, string>>;

export interface CorpusRef {
  readonly label: string;
  readonly commit: string;
}

export type CorpusRefResolution =
  | { readonly found: true; readonly reference: CorpusRef }
  | { readonly found: false; readonly label: string };

export interface CorpusManaged {
  readonly repository: string;
  readonly previous: string;
  readonly blocked?: "local_changes" | "local_commits";
  readonly changes: readonly string[];
}

export type CorpusRepositoryState =
  | { readonly kind: "not_repository" }
  | { readonly kind: "foreign_origin"; readonly repository: string; readonly origin: string }
  | { readonly kind: "managed"; readonly state: CorpusManaged };

export interface CorpusRepositoryDetails {
  readonly commit: string;
  readonly date: string;
  readonly ref: string;
  readonly origin: string;
  readonly changes: string;
  readonly checked: string;
  readonly available: string | undefined;
}

export type CorpusRepositoryStatus =
  | { readonly kind: "available"; readonly details: CorpusRepositoryDetails }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unreadable" };

export interface CorpusRepository {
  unsafe(value: string | undefined): boolean;
  clone(repository: string, directory: string): Promise<void>;
  hasRefs(directory: string): Promise<boolean>;
  resolveRef(directory: string, ref: string | undefined): Promise<CorpusRefResolution>;
  sparse(directory: string, paths: readonly string[]): Promise<void>;
  checkout(directory: string, commit: string): Promise<void>;
  readerAt(directory: string, commit: string): (path: string) => Promise<string>;
  recordCheck(directory: string): Promise<void>;
  storeRef(directory: string, label: string): Promise<void>;
  storedRef(directory: string): Promise<string>;
  fetch(directory: string, repository: string): Promise<void>;
  changedPaths(directory: string, previous: string, commit: string): Promise<readonly string[]>;
  managed(target: string, explicit?: string): Promise<CorpusRepositoryState>;
  installedDetails(root: string): Promise<CorpusRepositoryStatus>;
  commit(root: string): Promise<string>;
}

interface RepositoryResult {
  readonly repository: string;
  readonly ref: string;
  readonly commit: string;
}

interface CheckResult {
  readonly path: string;
  readonly repository: string;
  readonly ref: string;
  readonly installed: string;
  readonly available: string;
}

export type CorpusResult =
  | ({ readonly kind: "installed"; readonly operations: number } & RepositoryResult)
  | ({ readonly kind: "current" } & RepositoryResult)
  | ({ readonly kind: "updated"; readonly previous: string; readonly changes: JsonObject } & RepositoryResult)
  | { readonly kind: "left_alone" | "not_configured"; readonly path: string }
  | { readonly kind: "not_installed"; readonly path: string | null }
  | { readonly kind: "not_managed"; readonly path: string; readonly source: NonNullable<ApplicationConfiguration["corpus_source"]> }
  | ({ readonly kind: "up_to_date" } & CheckResult)
  | ({ readonly kind: "update_available"; readonly blocked?: CorpusManaged["blocked"]; readonly changes: JsonObject } & CheckResult);

export interface CorpusOutcome {
  readonly result: CorpusResult;
  readonly path?: string;
}

export type CorpusStatusSnapshot =
  | { readonly present: false }
  | { readonly present: true; readonly inspection: CorpusInspection; readonly repository: Exclude<CorpusRepositoryStatus, { readonly kind: "available" }> | { readonly kind: "unmanaged" } | { readonly kind: "available"; readonly details: CorpusRepositoryDetails; readonly check_due: boolean } };
