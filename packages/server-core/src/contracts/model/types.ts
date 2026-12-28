
export type Plane = string;

export type OperationMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE" | "HEAD";

export type ScalarType = "string" | "integer" | "number" | "boolean";

export type DescriptorType = ScalarType | "array" | "object" | "binary";

type ResponseDescriptorType = DescriptorType | "dynamic_scalar_record" | "discriminated_items";

export type RequestDescriptorType = ScalarType | "array" | "object" | "binary" | "dynamic_scalar" | "discriminated_scalar";

export type JsonScalar = string | number | boolean | null;

export type OperationContractErrorCode = "unsupported_schema" | "invalid_contract";

export type ContractSide = "request" | "response";

export type ExecutionIdentity = "delegated_only" | "application_only" | "either";

export interface CredentialSensitivity {
  readonly kind: "credential";
  readonly when: "always" | "uri_has_userinfo_or_query";
}

export interface UnsupportedCredentialInput {
  readonly path: string;
  readonly required: boolean;
}

export interface RequestDescriptor {
  readonly fixedValue?: JsonScalar;
  readonly nullable?: boolean;
  readonly type: RequestDescriptorType;
  readonly sensitivity?: CredentialSensitivity;
  readonly format?: string;
  readonly enum_ref?: number;
  readonly min_length?: number;
  readonly max_length?: number;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly exclusive_minimum?: boolean;
  readonly maximum?: number;
  readonly exclusive_maximum?: boolean;
  readonly min_items?: number;
  readonly max_items?: number;
  readonly min_properties?: number;
  readonly not_values?: readonly JsonScalar[];
  readonly items?: RequestDescriptor;
  readonly members?: readonly RequestMember[];
}

export interface SqlTokenSet {
  readonly member: string;
  readonly value: JsonScalar;
}

export interface SqlTokenDeclaration {
  readonly encoding: "token" | "json_text";
  readonly template?: unknown;
  readonly sets: readonly SqlTokenSet[];
  readonly absent: readonly string[];
  readonly present: readonly string[];
}

export interface SqlTokenField {
  readonly slot: string;
  readonly within?: string;
  readonly mode: "opaque_binding" | "sql_token";
  readonly maxDecodedBytes: number;
  readonly declaration: SqlTokenDeclaration;
}

export interface MemberDeprecation {
  readonly reason: string;
  readonly replacements?: readonly { readonly plane: string; readonly spotultra_id: string }[];
}

export interface RequestMember extends RequestDescriptor {
  readonly name: string;
  readonly required: boolean;
  readonly recursive?: true;
  readonly deprecated?: MemberDeprecation;

  readonly credentialInput?: {
    readonly mode: "opaque_binding" | "sql_token";
    readonly maxDecodedBytes: number;
    readonly sqlToken?: SqlTokenDeclaration;
  };
}

export interface RequestSection {
  readonly members: readonly RequestMember[];
}

export interface RequestBodySection {
  readonly wireFormat?: string;
  readonly mediaType?: string;
  readonly required: boolean;
  readonly root: RequestDescriptor;
  readonly members?: readonly RequestMember[];

  readonly inlineBinary?: {
    readonly contentType: "application/octet-stream";
    readonly inputEncoding: "base64";
    readonly maxDecodedBytes?: number;
  };

  readonly inlineMultipartFile?: {
    readonly partName: "file";
    readonly contentType: "application/octet-stream";
    readonly inputEncoding: "base64";
    readonly maxDecodedBytes?: number;
    readonly filenamePolicy: {
      readonly allowedExactNames: readonly string[];
      readonly allowedSuffixes: readonly string[];
    };
  };

  readonly privateMultipartFile?: {
    readonly fieldName: "file";
    readonly maximumBytes: number;
    readonly allowedFilenames: readonly string[];
    readonly allowedExtensions: readonly string[];
    readonly allowedMediaTypes: readonly string[];
  };
}

export interface ResponseMember {
  readonly nullable?: boolean;
  readonly recursive?: true;
  readonly members?: readonly ResponseMember[];
  readonly additionalPropertiesType?: ScalarType;
  readonly name: string;
  readonly type: DescriptorType | "discriminated_scalar";
  readonly alwaysPresent: boolean;

  readonly nameSemantics?: "literal";
  readonly binaryFormat: boolean;
  readonly format?: string;
  readonly enum_ref?: number;
  readonly aliases?: readonly string[];
  readonly coercion?: ScalarCoercion;
  readonly items?: ResponseDescriptor;
  readonly sensitivity?: CredentialSensitivity;
}

export type ScalarCoercion = "canonical_base10_integer_string" | "canonical_boolean_string";

export interface ResponseDescriptor {
  readonly nullable?: boolean;
  readonly additionalPropertiesType?: ScalarType;
  readonly type: ResponseDescriptorType;
  readonly binaryFormat: boolean;
  readonly format?: string;
  readonly enum_ref?: number;
  readonly aliases?: readonly string[];
  readonly coercion?: ScalarCoercion;
  readonly items?: ResponseDescriptor;
  readonly members?: readonly ResponseMember[];
  readonly sensitivity?: CredentialSensitivity;
}

export type LifecycleKind =
  | "terminal"
  | "fabric_core_lro"
  | "accepted_with_reconciliation_read"
  | "accepted_untrackable";

export interface OperationIdentityReference {
  readonly plane: Plane;
  readonly spotultraId: string;
}

export interface SlotBinding {
  readonly from: string;
  readonly to: string;
}

export interface ReconciliationCompletion {
  readonly path: string;
  readonly pendingValues: readonly JsonScalar[];
  readonly succeededValues: readonly JsonScalar[];
  readonly failedValues: readonly JsonScalar[];
  readonly endedValues: readonly JsonScalar[];
}

export interface ResponseLocationTarget {
  readonly kind: "response_location";
  readonly header: string;
  readonly retryAfterHeader?: string;
  readonly origin?: "contracted";
}

export type ReconciliationResult = OperationIdentityReference & {
  readonly bindings: readonly SlotBinding[];
};

export interface ReconciliationMatch {
  readonly from: string;
  readonly to: string;
}

export interface TerminalContinuation {
  readonly header: string;
  readonly to: string;
}

export type ReconciliationRead = OperationIdentityReference & {
  readonly recoverUncertainWrite?: true;
  readonly pollDelaySeconds?: number;
  readonly completion: ReconciliationCompletion;
  readonly result?: ReconciliationResult;
  readonly initial?: string;
  readonly match?: ReconciliationMatch;
} & (
  | {
      readonly target?: undefined;
      readonly bindings: readonly SlotBinding[];
    }
  | {
      readonly target: ResponseLocationTarget;
      readonly bindings: readonly SlotBinding[];
    }
);

export type ReconciliationReadCandidate = OperationIdentityReference & {
  readonly target: ResponseLocationTarget;
  readonly bindings: readonly SlotBinding[];
} & (
  | {
      readonly disposition: "poll";
      readonly completion: ReconciliationCompletion;
    }
  | {
      readonly disposition: "accepted_untrackable";
      readonly completion?: undefined;
    }
);

export type ResponseLifecycle =
  | { readonly kind: "terminal"; readonly continuation?: TerminalContinuation }
  | { readonly kind: "fabric_core_lro"; readonly resultStatus?: number }
  | { readonly kind: "accepted_untrackable" }
  | {
      readonly kind: "accepted_with_reconciliation_read";
    } & (
      | { readonly read: ReconciliationRead; readonly reads?: undefined }
      | { readonly read: never; readonly reads: readonly ReconciliationReadCandidate[] }
    );

export interface PaginationDeclaration {
  readonly collectionPath: string;
  readonly continuationUriPath?: string;
  readonly continuationTokenPath?: string;
  readonly tokenQueryParameter?: string;
  readonly tokenBodyMember?: string;
  readonly continuationMode?: "token_only";
  readonly tokenTransform?: "url_decode_then_single_quote";
}

export interface DiscriminatorBranch {
  readonly value: JsonScalar;
  readonly members: readonly string[];
  readonly required: readonly string[];
  readonly memberTypes?: readonly DiscriminatorMemberType[];
}

export interface DiscriminatorMemberType {
  readonly path: string;
  readonly type: ScalarType | "array";
  readonly format?: string;
  readonly items?: ResponseDescriptor;
}

export interface DiscriminatorScope {
  readonly path: string;
  readonly values: readonly JsonScalar[];
}

export interface DiscriminatorDefinition {
  readonly path: string;
  readonly ownership: "person_owned" | "derived";
  readonly derivedValue?: JsonScalar;
  readonly scope?: DiscriminatorScope;
  readonly branches: readonly DiscriminatorBranch[];
}

export interface RequiredWrapper {
  readonly path: string;
  readonly when: "always" | "parent_present";
}

export type GroupRule = "exactly_one" | "at_most_one";

export interface MemberGroup {
  readonly members: readonly string[];
  readonly choose: GroupRule;
}

export interface ResponseVariant {
  readonly headers?: readonly ResponseMember[];
  readonly wireFormat?: string;
  readonly mediaType?: string;
  readonly status: number;
  readonly lifecycle: ResponseLifecycle;
  readonly root: ResponseDescriptor | null;
  readonly pagination?: PaginationDeclaration;

  readonly resultCollection?: { readonly collectionPath: string };
  readonly discriminators?: readonly DiscriminatorDefinition[];
  readonly selectablePaths: readonly string[];
  readonly nullableContainers?: readonly string[];
  readonly credentialMaterialWithheld?: readonly string[];

  readonly privateArtifactOutput?: {
    readonly maximumBytes: number;
    readonly allowedMediaTypes: readonly string[];
    readonly logicalFilename: string;
    readonly text?: true;
  };
  readonly namesByOpening?: readonly NameByOpening[];
}

export interface NameByOpening {
  readonly opening: string;
  readonly filename: string;
}

export interface AbsentResponse {
  readonly status: number;
  readonly errorCodes: readonly string[];
}

export interface EtagConcurrencyPolicy {
  readonly read: OperationIdentityReference & {
    readonly bindings: readonly SlotBinding[];
    readonly etag:
      | { readonly source: "header"; readonly name: string }
      | { readonly source: "response"; readonly path: string };
  };
  readonly apply:
    | { readonly location: "header"; readonly name: string }
    | { readonly location: "body"; readonly name: string };
}

export type LifecycleTracking =
  | {
    readonly role: "status";
    readonly operation_id_header: string;
    readonly state_path: string;
    readonly pending_values: readonly string[];
    readonly succeeded_values: readonly string[];
    readonly failed_values: readonly string[];
  }
  | {
    readonly role: "result";
    readonly transient_result_statuses: readonly number[];
    readonly result_status_aliases: Readonly<Record<string, number>>;
  };

export interface LoadedOperationContract {
  readonly notFoundDiagnostic?: {
    readonly kind: "item_not_found" | "path_not_found";
    readonly status: number;
    readonly errorCodes: readonly string[];
  };
  readonly lifecycleTracking?: LifecycleTracking;
  readonly recovery?: {
    readonly read: ReconciliationRead;
    readonly status: number;
    readonly header: string;
    readonly slot: string;
  };
  readonly transport?: {
    readonly metadata_header?: string;
    readonly path_encoding?: Readonly<Record<string, "segments">>;
    readonly query_serialization?: Readonly<Record<string, "repeat" | "comma">>;
    readonly continuation_token_only_body?: true;
    readonly zero_content_length?: true;
    readonly empty_response?: true;
    readonly enforce_artifact_media_types?: true;
    readonly xml_root?: string;
    readonly xml_array_items?: Readonly<Record<string, string>>;
    readonly response_xml_root?: string;
    readonly response_xml_array_items?: Readonly<Record<string, string>>;
    readonly response_xml_text?: readonly string[];
  };
  readonly sourceDocument: Readonly<Record<string, unknown>>;
  readonly plane: Plane;
  readonly spotultraId: string;
  readonly operation: string;
  readonly method: OperationMethod;
  readonly effect?: "read";
  readonly path: string;
  readonly host: string;
  readonly executionIdentity?: ExecutionIdentity;
  readonly hostParameters?: RequestSection | null;
  readonly pathParameters?: RequestSection | null;
  readonly queryParameters?: RequestSection | null;
  readonly headerParameters?: RequestSection | null;
  readonly body?: RequestBodySection | null;
  readonly responseVariants: readonly ResponseVariant[];
  readonly absentResponses?: readonly AbsentResponse[];
  readonly requestDiscriminators?: readonly DiscriminatorDefinition[];
  readonly requiredWrappers?: readonly RequiredWrapper[];
  readonly memberGroups?: readonly MemberGroup[];
  readonly concurrency?: EtagConcurrencyPolicy | null;
  readonly selectablePaths: readonly string[];
  readonly unsupportedCredentialInputs?: readonly UnsupportedCredentialInput[];
  readonly sqlTokenFields?: readonly SqlTokenField[];
  readonly conditionalCredentialInputPaths?: readonly string[];
}
