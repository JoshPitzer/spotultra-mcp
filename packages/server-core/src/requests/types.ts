import type { JsonScalar, LoadedOperationContract, RequestDescriptor } from "../contracts/index.js";

export interface RequestEnum {
  readonly id: number;
  readonly type: string;
  readonly values: readonly JsonScalar[];
  readonly closed: boolean;
}

export interface ResolvedDescriptor extends Omit<RequestDescriptor, "enum_ref" | "items" | "members"> {
  readonly input_encoding?: string;
  readonly content_type?: string;
  readonly max_decoded_bytes?: number;
  readonly input_transport?: string;
  readonly part_name?: string;
  readonly filename_policy?: { readonly allowed_exact_names: readonly string[]; readonly allowed_suffixes: readonly string[] };
  readonly permitted_values?: readonly JsonScalar[];
  readonly values_closed?: boolean;
  readonly items?: ResolvedDescriptor;
  readonly members?: readonly ResolvedMember[];
  readonly credential_input?: { readonly mode: "opaque_binding" | "sql_token"; readonly max_decoded_bytes: number; readonly accepts?: string; readonly instruction?: string; readonly sql_token?: { readonly marker: string; readonly says: string; readonly sets?: readonly { readonly member: string; readonly value: JsonScalar }[]; readonly absent?: readonly string[]; readonly present?: readonly string[] } };
}

export interface ResolvedMember extends ResolvedDescriptor {
  readonly name: string;
  readonly required: boolean;
  readonly recursive?: true;
}

export interface RequestSlot {
  readonly key: string;
  readonly location: "path" | "query" | "header" | "body";
  readonly name: string;
  readonly required: boolean;
  readonly descriptor: ResolvedDescriptor;
  readonly server_owned?: boolean;
}

export interface RequestLimits {
  readonly max_value_bytes: number;
  readonly max_values_bytes: number;
  readonly max_value_nodes: number;
  readonly max_value_depth: number;
  readonly max_slots: number;
  readonly max_body_bytes?: number;
  readonly display_max_text_bytes?: number;
}

export interface RequestViolation {
  readonly key: string;
  readonly path: string;
  readonly code: string;
  readonly bound?: string;
  readonly actual?: number;
  readonly limit?: number;
}

export class RequestCompositionError extends Error {
  readonly code: string;
  readonly violations: readonly RequestViolation[];
  readonly reason?: string;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: string, violations: readonly RequestViolation[] = [], reason?: string, details?: Readonly<Record<string, unknown>>) {
    super(code);
    this.name = RequestCompositionError.name;
    this.code = code;
    this.violations = Object.freeze([...violations]);
    if (reason !== undefined) this.reason = reason;
    if (details !== undefined) this.details = details;
  }
}

export interface SensitiveInputBindings {
  resolve(name: string): Uint8Array | null;
}

export interface RequestWirePolicy {
  readonly request_body?: "none";
  readonly xml_root?: string;
  readonly xml_array_items?: Readonly<Record<string, string>>;
  readonly path_encoding?: Readonly<Record<string, "segments">>;
  readonly query_serialization?: Readonly<Record<string, "repeat" | "comma" | "json">>;
  readonly binary_encoding?: "base64";
  readonly binary_max_bytes?: number;
  readonly media_type?: string;
}

export interface ComposeRequestInput {
  readonly contract: LoadedOperationContract;
  readonly raw?: Readonly<Record<string, unknown>>;
  readonly values: unknown;
  readonly enums: ReadonlyMap<number, RequestEnum>;
  readonly limits: RequestLimits;
  readonly bindings?: SensitiveInputBindings;
  readonly base_url?: string;
  readonly fixed_query?: Readonly<Record<string, JsonScalar>>;
  readonly wire_policy?: RequestWirePolicy;
  readonly review_key?: string;
  readonly shown_as?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
}

export interface BodyFile {
  readonly location: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly written: string;
  readonly wire_bytes: number;
  readonly block_sha256?: readonly string[];
}

export interface StreamedBody {
  readonly parts: readonly (Uint8Array | BodyFile)[];
  readonly bytes: number;
}

export interface ComposedOperationRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array | StreamedBody;
  readonly display: {
    readonly method: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: unknown;
  };
  readonly bound_values: Readonly<Record<string, unknown>>;
  readonly slots: readonly RequestSlot[];
  readonly sql_token?: SqlTokenRequest;
}

export interface SqlTokenFill {
  readonly overhead: number;
  readonly limit: number;
}

export interface SqlTokenRequest {
  readonly fills: readonly SqlTokenFill[];
}
