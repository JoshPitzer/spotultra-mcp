import type { JsonObject } from "@spotultra/gateway-core";
import type { AuthenticationSettings } from "../types.js";

export interface ApplicationCertificateConfiguration {
  readonly private_key_file: string;
  readonly thumbprint_sha256: string;
  readonly passphrase_env?: string;
}

export interface ApplicationAuthenticationConfiguration {
  readonly tenant_id: string;
  readonly client_id: string;
  readonly client_secret_env?: string;
  readonly certificate?: ApplicationCertificateConfiguration;
}

export interface ApplicationAuthenticationContext {
  readonly tenant_id: string;
  readonly client_id: string;
}

export interface ApplicationAuthenticationInput {
  readonly settings: AuthenticationSettings;
  readonly configuration?: ApplicationAuthenticationConfiguration;
}

export interface ApplicationAuthentication {
  acquire(resource: string, signal?: AbortSignal): Promise<string>;
  context(): ApplicationAuthenticationContext | undefined;
  status(): JsonObject;
}
