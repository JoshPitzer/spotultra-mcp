import type { CredentialProvider, JsonObject } from "@spotultra/gateway-core";

export type AuthenticationMode = "own-app" | "microsoft-cli" | "azure-cli";

export interface AuthenticationSettings {
  readonly authority_origin: string;
  readonly alternative_client_id: string;
  readonly resources: Readonly<Record<string, { readonly scopes: readonly string[]; readonly optional?: boolean }>>;
  readonly cache: {
    readonly service: string;
    readonly directory: string;
    readonly selection_file: string;
    readonly grants_file: string;
    readonly signal_file: string;
    readonly windows_file: string;
    readonly metadata_max_bytes: number;
  };
  readonly browser: Readonly<Record<string, { readonly command: string; readonly arguments: readonly string[] }>>;
  readonly azure_cli: {
    readonly commands: Readonly<Record<string, readonly (readonly string[])[]>> & { readonly default: readonly (readonly string[])[] };
    readonly max_output_bytes: number;
    readonly refresh_margin_ms: number;
    readonly missing_messages: readonly string[];
  };
  readonly token_timeout_ms: number;
  readonly silent_acquire_attempts: number;
  readonly application: { readonly credential_max_bytes: number };
  readonly login_timeout_ms: number;
  readonly success_message: string;
  readonly error_message: string;
  readonly configuration_required_message?: string;
}

export interface AuthenticationInput {
  readonly home: string;
  readonly tenant_id?: string;
  readonly client_id?: string;
  readonly mode: AuthenticationMode;
  readonly settings: AuthenticationSettings;
  readonly consent_scopes?: readonly string[];
}

export interface LoginOptions {
  readonly resource?: string;
  readonly consent?: boolean;
}

export interface Authentication extends CredentialProvider {
  context(signal?: AbortSignal): Promise<AuthenticationContext>;
  login(options: LoginOptions): Promise<JsonObject>;
  status(): Promise<JsonObject>;
  logout(): Promise<JsonObject>;
  granted(resource: string): readonly string[] | undefined;
  optional(): Promise<Readonly<Record<string, readonly string[]>>>;
  inspect(scopes: readonly string[]): Promise<Inspection>;
}

export type MicrosoftFailure = {
  readonly microsoft_error?: string;
  readonly microsoft_code?: string;
};

type InspectionReason = "not_configured" | "not_signed_in" | "not_granted" | "account_unavailable" | "interaction_required" | "token_unavailable";

export type InspectionRefusal = MicrosoftFailure & { readonly refused: InspectionReason };

export type Inspection = { readonly granted: readonly string[] } | InspectionRefusal;

export interface AuthenticationContext {
  readonly tenant_id: string;
  readonly account_id: string;
}

export interface AuthenticationIdentity {
  readonly tenantId: string;
  readonly clientId: string;
  readonly authority: string;
  readonly partition: string;
  readonly directory: string;
  readonly selectionPath: string;
  readonly grantsPath: string;
}

export interface AccountSelection {
  readonly homeAccountId: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly authority: string;
  readonly username: string;
}
