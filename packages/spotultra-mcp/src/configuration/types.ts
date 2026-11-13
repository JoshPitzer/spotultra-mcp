import type { ApplicationAuthenticationConfiguration, AuthenticationSettings } from "@spotultra/authentication";
import type { GatewayLimits, JsonObject, UpstreamDefinition, UpstreamLimits } from "@spotultra/gateway-core";
import type { DataLayoutSettings } from "../data/setup.js";

export type CommandName = "setup" | "status" | "login" | "logout" | "help";
export type ValueOption = "profile" | "home" | "data_home" | "corpus_root" | "tenant_id" | "client_id" | "auth_mode" | "resource";
export type FlagOption = "consent" | "stdio";
export type DataSource = "option" | "environment" | "record";
export type DataState = "ready" | "not_set_up" | "missing" | "not_created" | "record_invalid";

export interface CliSettings {
  readonly commands: Readonly<Record<CommandName, readonly string[]>>;
  readonly help_flags: readonly string[];
  readonly options: Readonly<Record<ValueOption, string>>;
  readonly flags: Readonly<Record<FlagOption, string>>;
  readonly option_prefix: string;
  readonly value_separator: string;
  readonly home_shorthand: string;
  readonly messages: Readonly<Record<"unknown_command" | "unexpected_argument" | "unknown_option" | "option_value" | "flag_value" | "flag_repeated" | "login_only" | "serve_only" | "waiting", string>>;
}

export interface DataMessages {
  readonly home_required: string;
  readonly not_directory: string;
  readonly broken_link: string;
  readonly failed: string;
  readonly reasons: Readonly<Record<string, string>>;
  readonly record_invalid: string;
  readonly recorded_source: string;
  readonly status: Readonly<Record<Exclude<DataState, "record_invalid">, string>>;
}

export interface RuntimeSettings {
  readonly schema_version: number;
  readonly instructions: string;
  readonly tool: { readonly name: string; readonly description: string; readonly annotations: Record<string, boolean> };
  readonly gateway_limits: GatewayLimits;
  readonly upstream_limits: UpstreamLimits;
  readonly profile_max_bytes: number;
  readonly stdio: { readonly max_buffer_bytes: number; readonly max_subscriptions: number };
  readonly default_auth_mode: "own-app" | "microsoft-cli";
  readonly environment: Readonly<Record<"home" | "profile" | "tenant_id" | "client_id" | "auth_mode" | "data_home" | "corpus_root", string>>;
  readonly data: DataLayoutSettings;
  readonly data_messages: DataMessages;
  readonly downloads_notice: Readonly<Record<DataState, string>>;
  readonly cli: CliSettings;
  readonly authored_host: {
    readonly hostname: string;
    readonly path: string;
    readonly request_max_bytes: number;
    readonly response_max_bytes: number;
    readonly request_timeout_ms: number;
    readonly shutdown_timeout_ms: number;
  };
  readonly authored_servers: Readonly<Record<string, {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly keywords: readonly string[];
    readonly requirements: readonly string[];
  }>>;
  readonly storage: {
    readonly profile_file: string;
    readonly data_location_file: string;
    readonly platforms: Readonly<Record<string, { readonly base: "home" | "environment"; readonly environment?: string; readonly segments: readonly string[] }>>;
  };
  readonly endpoint_policy: {
    readonly resources: Readonly<Record<string, readonly string[]>>;
    readonly public_origins: readonly string[];
    readonly private_hosts: readonly string[];
    readonly paths: Readonly<Record<string, readonly string[]>>;
  };
  readonly authentication: AuthenticationSettings;
  readonly help: string;
}

export interface UserProfile {
  readonly application_authentication?: ApplicationAuthenticationConfiguration;
  readonly authentication?: {
    readonly mode?: "own-app" | "microsoft-cli";
    readonly tenant_id?: string;
    readonly client_id?: string;
  };
  readonly corpus_root?: string;
  readonly disabled_servers?: readonly string[];
  readonly additional_servers?: readonly UpstreamDefinition[];
}

export interface ConfigurationOptions {
  readonly home?: string;
  readonly data_home?: string;
  readonly corpus_root?: string;
  readonly profile?: string;
  readonly tenant_id?: string;
  readonly client_id?: string;
  readonly auth_mode?: string;
}

export interface ApplicationConfiguration {
  readonly application_authentication?: ApplicationAuthenticationConfiguration;
  readonly package_root: string;
  readonly identity: { readonly name: string; readonly version: string };
  readonly settings: RuntimeSettings;
  readonly profile: UserProfile;
  readonly profile_path: string;
  readonly home: string;
  readonly data_home?: string;
  readonly data_source?: DataSource;
  readonly data_location_invalid: boolean;
  readonly data_location_path: string;
  readonly corpus_root?: string;
  readonly tool_schema: JsonObject;
  readonly definitions: readonly UpstreamDefinition[];
  readonly authentication: {
    readonly mode: "own-app" | "microsoft-cli";
    readonly tenant_id?: string;
    readonly client_id?: string;
  };
}
