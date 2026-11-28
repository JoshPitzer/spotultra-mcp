import type { JsonScalar, ScalarType } from "../contracts/index.js";

export interface ProjectionRequest {
  readonly select: readonly string[];
  readonly maxItems?: number;
  readonly maxBytes?: number;
}

export type ProjectionRefusalCode =
  | "invalid_operation_contract"
  | "invalid_projection_request"
  | "path_not_selectable"
  | "response_contract_violation"
  | "projection_too_large"
  | "no_selectable_response_paths"

  | "binary_response_not_inline";

export type ProjectionResult =
  | {
      readonly outcome: "projected";
      readonly data: unknown;
      readonly truncated: readonly string[];
      readonly credentialMaterialWithheld?: readonly string[];
      readonly match?: ProjectionMatchMetadata;
    }
  | {
      readonly outcome: "credential_material_withheld";
      readonly credentialMaterialWithheld: readonly string[];
      readonly truncated: readonly [];
    }
  | { readonly outcome: "no_content"; readonly data: null; readonly truncated: readonly []; readonly match?: ProjectionMatchMetadata }
  | { readonly outcome: "body_set_aside"; readonly data: null; readonly truncated: readonly [] }
  | {
      readonly outcome: "refused";
      readonly code: ProjectionRefusalCode;
      readonly diagnostic?: ProjectionDiagnostic;
    };

export interface ProjectionDiagnostic {

  readonly path?: string;

  readonly declared_path?: string;
  readonly constraint: string;
  readonly expected?: string;
  readonly actual?: string;
  readonly limit?: number;
  readonly observed?: number;
}

export type ProjectionMatchOutcome = "unique" | "no_match" | "multiple_matches" | "match_incomplete";

export type ProjectionMatchStopReason = "end_of_collection" | "collection_incomplete" | "second_match" | "match_slice_time" | "max_scan_items" | "projection_work_limit";

export interface ProjectionMatchMetadata {
  readonly matchOutcome: ProjectionMatchOutcome;
  readonly scannedItems: number;
  readonly scanComplete: boolean;
  readonly stopReason: ProjectionMatchStopReason;
}

export interface MatchCheckpoint {
  readonly offset: number;
  readonly matchedIndex?: number;
}

export interface MatchSlice {
  readonly from?: MatchCheckpoint;
  next?: MatchCheckpoint;
  verified?: { readonly checkpoint: MatchCheckpoint; readonly metadata: ProjectionMatchMetadata };
}

export interface NormalizedResponseMatch {
  readonly sliceMs?: number;
  readonly path: string;
  readonly equals: string | number | boolean;
  readonly collectionPath: string;
  readonly leafPath: string;
  readonly rootArray: boolean;
  readonly collectionAlwaysPresent: boolean;
  readonly leafAlwaysPresent: boolean;
  readonly leafNullable?: boolean;
  readonly collectionNullable?: boolean;
  readonly leafType: ScalarType;
  readonly enumValues?: readonly JsonScalar[];
}

export interface ProjectedCandidate {
  readonly outcome: "projected";
  readonly data: unknown;
  readonly truncated: readonly string[];
  readonly credentialMaterialWithheld?: readonly string[];
  readonly match?: ProjectionMatchMetadata;
}

export type StructuralInsertResult =
  | { readonly outcome: "inserted" }
  | { readonly outcome: "collision"; readonly reason: "non_container" | "occupied"; readonly at: string };

export interface NormalizedProjectionRequest {
  readonly select: readonly string[];
  readonly maxItems: number;
  readonly maxBytes: number;
}

export interface ProjectionBudget {
  workUnits: number;
  scalarBytes: number;
}

export interface ProjectionContext {
  readonly limits: ProjectionLimits;
  readonly selected: ReadonlySet<string>;
  readonly withheld: ReadonlySet<string>;
  readonly nullableContainers: ReadonlySet<string>;
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly truncatedSeen: Set<string>;
  readonly budget: ProjectionBudget;
  readonly enums: ReadonlyMap<number, { readonly values: readonly JsonScalar[]; readonly closed: boolean }>;
  discriminatedScalars: WeakMap<object, ReadonlyMap<string, ScalarType>>;
}

export interface ProjectionRuntimeOptions {

  readonly storedResult?: boolean;
  readonly limits?: ProjectionLimits;
  readonly status?: number;
  readonly enums?: ReadonlyMap<number, { readonly values: readonly JsonScalar[]; readonly closed: boolean }>;
  readonly match?: NormalizedResponseMatch;

  readonly matchCollectionComplete?: boolean;
  readonly matchSlice?: MatchSlice;

  readonly matchIncompleteReason?: Exclude<ProjectionMatchStopReason, "end_of_collection" | "second_match">;

  readonly contractDefaultSelection?: boolean;

  readonly frame?: (candidate: ProjectedCandidate) => unknown;
}

export type MatchScanResult =
  | { readonly kind: "unique"; readonly rawResponse: unknown; readonly metadata: ProjectionMatchMetadata }
  | { readonly kind: "result"; readonly metadata: ProjectionMatchMetadata };

export interface ProjectionLimits {
  readonly defaultMaxItems: number;
  readonly defaultMaxBytes: number;
  readonly minMaxItems: number;
  readonly maxMaxItems: number;
  readonly minMaxBytes: number;
  readonly maxMaxBytes: number;
  readonly maxSelectPaths: number;
  readonly maxPathBytes: number;
  readonly workUnits: number;
  readonly storedMaxItems: number;
  readonly storedMaxBytes: number;
  readonly storedWorkUnits: number;
  readonly maxCollectionScanContainers: number;
}
