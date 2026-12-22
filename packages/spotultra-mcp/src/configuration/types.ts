import type { OnboardingStep } from "./onboarding.js";
import type { ApplicationAuthenticationConfiguration, AuthenticationSettings } from "@spotultra/authentication";
import type { GatewayLimits, JsonObject, UpstreamDefinition, UpstreamLimits } from "@spotultra/gateway-core";
import type { DataLayoutSettings, DataMessages, DataState } from "./data.js";
import type { PermissionApi } from "./permissions.js";

export type CommandName = "setup" | "status" | "corpus_check" | "corpus_update" | "cli_register" | "cli_unregister" | "cli_status" | "tenant_set" | "app_requirements" | "app_check" | "app_consent" | "login" | "logout" | "onboarding" | "selftest" | "help";
export type ValueOption = "profile" | "home" | "data_home" | "corpus_root" | "corpus_repository" | "corpus_ref" | "tenant_id" | "client_id" | "auth_mode" | "resource" | "directory_lookup" | "cli_executable" | "section" | "file";
export type ListOption = Extract<ValueOption, "directory_lookup">;
export type ListChoices = Readonly<Record<ListOption, readonly string[]>>;
export type FlagOption = "consent" | "stdio" | "update_corpus" | "allow_sync_folder" | "move_data" | "leave_old_data";
export type CorpusSource = "option" | "environment" | "profile" | "installed";
export type CorpusState = "ready" | "missing" | "invalid" | "plans_unavailable" | "git_unavailable";
export type DataSource = "option" | "environment" | "record";
export type { OnboardingStep } from "./onboarding.js";

interface OfferedServer {
  readonly id: string;
  readonly exposed_as?: string;
  readonly instructions?: string;
  readonly name: string;
  readonly description: string;
  readonly keywords: readonly string[];
  readonly requirements: readonly string[];
}

interface HiddenServer {
  readonly id: string;
  readonly gateway: false;
}

export interface CliSettings {
  readonly commands: Readonly<Record<CommandName, readonly string[]>>;
  readonly section_command: CommandName;
  readonly help_flags: readonly string[];
  readonly options: Readonly<Record<ValueOption, string>>;
  readonly lists: {
    readonly options: Readonly<Record<ListOption, { readonly empty?: string }>>;
    readonly separator: { readonly source: string; readonly flags: string };
    readonly shown_separator: string;
  };
  readonly flags: Readonly<Record<FlagOption, string>>;
  readonly option_prefix: string;
  readonly value_separator: string;
  readonly home_shorthand: string;
  readonly token_separator: string;
  readonly messages: Readonly<Record<"unknown_command" | "unexpected_argument" | "unknown_option" | "option_value" | "list_value" | "list_invalid" | "list_empty" | "flag_value" | "flag_repeated" | "login_only" | "serve_only" | "setup_only" | "cli_executable_usage" | "tenant_set_usage" | "section_usage" | "file_usage" | "relocation_usage" | "state_home_unavailable" | "waiting", string>>;
}

export type CorpusMessage = "not_configured" | "git_unavailable" | "retrieve_failed" | "fetch_failed" | "check_failed" | "empty" | "git_failed" | "ref_unknown" | "invalid" | "update_invalid"
  | "not_repository" | "foreign_origin" | "local_changes" | "local_commits" | "left_alone" | "installed" | "updated" | "current" | "root_missing" | "placeholder_data_home" | "no_default"
  | "changes_blocked" | "commits_blocked" | "update_available" | "up_to_date" | "not_managed"
  | "change_summary" | "never_checked" | "filesystem_failed" | "existing_invalid";
export type CorpusStatusStep = Exclude<CorpusState, "missing"> | "current" | "update_available" | "check_due";
export type CorpusWayForward = "forward_update" | "forward_checked" | "forward_unmanaged";

export interface CorpusSettings {
  readonly repository: string | null;
  readonly git_command: string;
  readonly git_install: Readonly<Record<string, string>> & { readonly default: string };
  readonly timeout_ms: number;
  readonly max_buffer_bytes: number;
  readonly ref_config_key: string;
  readonly staging_prefix: string;
  readonly staging_bytes: number;
  readonly staging_encoding: string;
  readonly max_listed_changes: number;
  readonly commit_short_length: number;
  readonly checked_config_key: string;
  readonly check_interval_ms: number;
  readonly git_environment: Readonly<Record<string, string>>;
  readonly failure_output: Readonly<Record<"git_missing" | "access" | "network", readonly string[]>>;
  readonly sources: Readonly<Record<CorpusSource, string>>;
  readonly messages: Readonly<Record<CorpusMessage, string>> & {
    readonly reasons: Readonly<Record<"access" | "network" | "timeout" | "other", string>>;
    readonly install_steps: Readonly<Record<"install" | "without_data" | "unconfigured", string>>;
    readonly status: Readonly<Record<CorpusStatusStep | CorpusWayForward | "separator", string>>;
    readonly files_separator: string;
  };
}

interface ToolSettings {
  readonly name: string;
  readonly description: string;
  readonly annotations: Record<string, boolean>;
  readonly input_schema: JsonObject;
}

export interface InstructionPage {
  readonly name: string;
  readonly description: string;
  readonly related: readonly string[];
  readonly content: string;
}

export interface InstructionSet {
  readonly content: string;
  readonly topics: readonly InstructionPage[];
}

export interface EndpointDiscoverySettings {
  readonly resource: string;
  readonly request: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly engine: string;
  readonly server: string;
  readonly audience: string;
  readonly origins: readonly { readonly source: string; readonly flags: string }[];
  readonly path: string;
  readonly item: string;
  readonly members: Readonly<Record<"items" | "id" | "engines" | "name" | "servers" | "url" | "auth" | "audience", string>>;
  readonly cache_ms: number;
  readonly timeout_ms: number;
  readonly max_bytes: number;
}

interface LiveInstructions {
  readonly nested_separator: string;
  readonly table: Readonly<Record<"columns" | "rows", string>>;
  readonly tool_columns: readonly string[];
  readonly parameter_columns: readonly string[];
  readonly schema: Readonly<Record<"type" | "description" | "properties" | "required", string>>;
  readonly definitions: readonly string[];
}

interface InstructionsFiles {
  readonly package: Readonly<Record<string, string>>;
  readonly corpus: Readonly<Record<string, string>>;
  readonly separator: string;
  readonly index_file: string;
  readonly server_file: string;
  readonly tool_file: string;
  readonly extension: string;
  readonly encoding: string;
  readonly modes: Readonly<Record<"servers" | "operations", string>>;
  readonly sources: Readonly<Record<"offline" | "live", string>>;
  readonly arguments: Readonly<Record<"mode" | "source" | "server_id" | "tool" | "parameter" | "context", string>>;
  readonly live: LiveInstructions;
  readonly reply: Readonly<Record<"server_id" | "tool" | "tool_instructions" | "instructions" | "parameters" | "tools" | "servers" | "not_available" | "available" | "modes" | "sources" | "field" | "accepted_fields" | "source" | "description" | "parameter_schemas" | "tool_schema", string>>;
  readonly errors: Readonly<Record<"mode_invalid" | "source_invalid" | "not_accepted" | "server_unknown" | "tool_unknown" | "parameter_unknown" | "instructions_unavailable", { readonly code: string; readonly message: string }>>;
}

export interface RuntimeSettings {
  readonly instructions: string;
  readonly instructions_server: string;
  readonly instructions_server_separator: string;
  readonly instructions_separator: string;
  readonly tool: { readonly name: string; readonly description: string; readonly annotations: Record<string, boolean> };
  readonly gateway_limits: GatewayLimits;
  readonly upstream_limits: UpstreamLimits;
  readonly profile_max_bytes: number;
  readonly server_directory: { readonly corpus: readonly string[]; readonly package: readonly string[]; readonly listed: readonly string[] };
  readonly stdio: { readonly max_subscriptions: number; readonly spool: { readonly threshold_bytes: number; readonly chunk_bytes: number; readonly check_max_bytes: number } };
  readonly default_auth_mode: "own-app" | "microsoft-cli";
  readonly environment: Readonly<Record<"home" | "profile" | "tenant_id" | "client_id" | "auth_mode" | "data_home" | "corpus_root" | "corpus_repository", string>>;
  readonly corpus: CorpusSettings;
  readonly data: DataLayoutSettings;
  readonly data_messages: DataMessages;
  readonly downloads_notice: Readonly<Record<DataState, string>>;
  readonly tools: {
    readonly status: ToolSettings;
    readonly instructions: ToolSettings;
  };
  readonly instructions_files: InstructionsFiles;
  readonly onboarding: {
    readonly incomplete: string;
    readonly complete: string;
    readonly restart: string;
    readonly restart_step: string;
    readonly program_separator: string;
    readonly section_unknown: string;
    readonly section_heading: string;
    readonly sections_heading: string;
    readonly first_sections: readonly string[];
    readonly separator: string;
    readonly pending: Readonly<Record<OnboardingStep, string>>;
    readonly actions: Readonly<Record<OnboardingStep, string>>;
    readonly server: { readonly name: string; readonly command: string };
  };
  readonly cli: CliSettings;
  readonly upstream_transport: {
    readonly no_time_limit: number;
    readonly private_kind: UpstreamDefinition["kind"];
    readonly authorization_header: string;
    readonly removed_headers: readonly string[];
    readonly authorization_prefix: string;
    readonly private_token: { readonly max_chars: number; readonly pattern: string; readonly flags: string };
    readonly request: { readonly redirect: RequestRedirect; readonly credentials: RequestCredentials };
    readonly errors: Readonly<Record<"credential_binding_refused" | "private_auth_required" | "private_cancelled" | "private_auth_unavailable" | "private_auth_invalid" | "response_endpoint_refused", { readonly code: string; readonly message: string }>>;
  };
  readonly authored_host: {
    readonly hostname: string;
    readonly path: string;
    readonly no_time_limit: number;
    readonly shutdown_timeout_ms: number;
  };
  readonly direct_host: RuntimeSettings["authored_host"] & {
    readonly servers: readonly string[];
    readonly file_extension: string;
  };
  readonly cli_install: {
    readonly scaffold_file: string;
    readonly catalog_state: DataState;
  };
  readonly authored_composition: {
    readonly errors: Readonly<Record<"not_enabled" | "no_factory" | "no_authority" | "closing" | "identity_unavailable" | "account_changed" | "account_changed_during_token" | "account_changed_for_application" | "account_changed_during_application_token" | "application_tenant_mismatch" | "start_failed" | "takes_invalid" | "no_exposed_tool" | "direct_unavailable", { readonly code: string; readonly message: string }>> & {
      readonly start_failed_host: { readonly code: string; readonly message: string; readonly cause: string };
      readonly close_incomplete: { readonly message: string };
      readonly token_unavailable: { readonly message: string };
    };
    readonly source: NonNullable<UpstreamDefinition["source"]>;
    readonly failed_outcome: PromiseRejectedResult["status"];
    readonly shared_downloads_root: string;
    readonly spool_root: string;
    readonly endpoint: string;
    readonly unbound_port: string;
    readonly connection_key: string;
    readonly credential_bytes: number;
    readonly credential_encoding: string;
    readonly client_wait_ms: Readonly<Record<string, number>>;
  };
  readonly authored_servers: Readonly<Record<string, OfferedServer | HiddenServer>>;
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
  readonly endpoint_discovery: Readonly<Record<string, EndpointDiscoverySettings>>;
  readonly authentication: AuthenticationSettings;
  readonly sign_in_scopes: {
    readonly consent: "user";
    readonly separator: string;
    readonly modes: Readonly<Partial<Record<"own-app" | "microsoft-cli", Readonly<Record<string, { readonly audience: string; readonly permissions: string }>>>>>;
  };
  readonly directory_lookup: {
    readonly resource: string;
    readonly permissions: string;
    readonly shown_separator: string;
    readonly scope_separator: string;
    readonly messages: Readonly<Record<"enabled" | "not_chosen" | "not_granted" | "nothing_granted" | "mode_unsupported", string>>;
  };
  readonly help: string;
}

export interface SignInSettings {
  readonly settings: AuthenticationSettings;
  readonly consent_scopes: readonly string[];
}

export interface TenantChange {
  readonly previous_tenant_id?: string;
  readonly removed_client_id?: string;
}

export interface UserProfile {
  readonly application_authentication?: ApplicationAuthenticationConfiguration;
  readonly authentication?: {
    readonly mode?: "own-app" | "microsoft-cli";
    readonly tenant_id?: string;
    readonly client_id?: string;
    readonly directory_lookup?: readonly string[];
  };
  readonly corpus_root?: string;
  readonly corpus_repository?: string;
  readonly disabled_servers?: readonly string[];
  readonly additional_servers?: readonly UpstreamDefinition[];
}

export interface ConfigurationOptions {
  readonly home?: string;
  readonly data_home?: string;
  readonly corpus_root?: string;
  readonly corpus_repository?: string;
  readonly corpus_ref?: string;
  readonly profile?: string;
  readonly tenant_id?: string;
  readonly client_id?: string;
  readonly auth_mode?: string;
  readonly directory_lookup?: readonly string[];
}

export interface ApplicationConfiguration {
  readonly application_authentication?: ApplicationAuthenticationConfiguration;
  readonly package_root: string;
  readonly entry_path: string;
  readonly identity: { readonly name: string; readonly version: string };
  readonly settings: RuntimeSettings;
  readonly profile: UserProfile;
  readonly profile_path: string;
  readonly profile_explicit: boolean;
  readonly home: string;
  readonly home_explicit: boolean;
  readonly data_home?: string;
  readonly data_source?: DataSource;
  readonly data_location_invalid: boolean;
  readonly data_location_path: string;
  readonly corpus_root?: string;
  readonly corpus_source?: CorpusSource;
  readonly corpus_repository?: string;
  readonly corpus_repository_explicit: boolean;
  readonly corpus_ref?: string;
  readonly tool_schema: JsonObject;
  readonly instructions: string;
  readonly definitions: readonly UpstreamDefinition[];
  readonly authentication: {
    readonly mode: "own-app" | "microsoft-cli";
    readonly tenant_id?: string;
    readonly client_id?: string;
    readonly directory_lookup?: readonly string[];
  };
  readonly sign_in: SignInSettings;
  readonly lookup_kinds: Readonly<Record<string, readonly string[]>>;
  readonly permission_apis: readonly PermissionApi[];
}
