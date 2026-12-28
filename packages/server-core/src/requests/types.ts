import type { JsonScalar, LoadedOperationContract, MemberDeprecation, RequestDescriptor } from "../contracts/index.js";
import type { EnumChoices, EnumDeprecation } from "./enums.js";
import type { JsonValue } from "../shared/json.js";
import type { SqlTokenRequest, StreamedBody } from "../shared/wire.js";

export interface RequestEnum {
  readonly type: string;
  readonly values: readonly JsonScalar[];
  readonly closed: boolean;
  readonly choices: EnumChoices;
}

export interface ResolvedDescriptor extends Omit<RequestDescriptor, "enum_ref" | "items" | "members"> {
  readonly metadata_header?: true;
  readonly input_encoding?: string;
  readonly content_type?: string;
  readonly max_decoded_bytes?: number;
  readonly input_transport?: string;
  readonly part_name?: string;
  readonly filename_policy?: { readonly allowed_exact_names: readonly string[]; readonly allowed_suffixes: readonly string[] };
  readonly deprecated?: MemberDeprecation;
  readonly permitted_values?: readonly JsonScalar[];
  readonly deprecated_values?: readonly EnumDeprecation[];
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
  readonly location: "host" | "path" | "query" | "header" | "body";
  readonly name: string;
  readonly required: boolean;
  readonly descriptor: ResolvedDescriptor;
  readonly server_owned?: boolean;
}

export interface StandIn {
  readonly characters: number;
  readonly placeholders: number;
  readonly sha256: string;
  text(): string | undefined;
}

export interface RequestLimits {
  readonly max_value_depth: number;
  readonly max_slots: number;
  readonly display_max_text_bytes: number;
}

interface ViolationFacts {
  readonly key: string;
  readonly path: string;
  readonly code: string;
  readonly bound?: string;
  readonly actual?: number;
  readonly limit?: number;
  readonly says?: string;
  readonly members?: readonly string[];
}

export interface CollectedViolation extends ViolationFacts {
  readonly expected?: JsonValue;
  readonly guarded?: true;
}

export interface RequestViolation extends ViolationFacts {
  readonly expected?: Exclude<JsonValue, JsonValue[]>;
  readonly expected_list?: number;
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

export interface ComposeRequestInput {
  readonly contract: LoadedOperationContract;
  readonly values: unknown;
  readonly enums: ReadonlyMap<number, RequestEnum>;
  readonly limits: RequestLimits;
  readonly bindings?: SensitiveInputBindings;
  readonly fixed_query?: Readonly<Record<string, JsonScalar>>;
  readonly review_key?: string;
  readonly shown_as?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  readonly stand_ins?: ReadonlyMap<string, StandIn>;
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
