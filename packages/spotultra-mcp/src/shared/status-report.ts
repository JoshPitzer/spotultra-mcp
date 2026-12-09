import type { JsonObject, JsonValue } from "@spotultra/gateway-core";
import type { OnboardingStep } from "../configuration/onboarding.js";

export type AuthenticationReport = JsonObject & { readonly account?: { readonly username?: string } };

export type CorpusReport = JsonObject & {
  readonly value_sources?: JsonObject;
  readonly in_kind?: JsonObject;
  readonly capability_gaps?: JsonObject;
};

export type DataReport = JsonObject & {
  readonly state: string;
  readonly downloads?: string;
  readonly files?: string;
  readonly warnings?: JsonValue[];
};

export interface OnboardingStatus {
  readonly complete: boolean;
  readonly pending: readonly OnboardingStep[];
  readonly actions: readonly string[];
  readonly next_step: string;
}

export interface Install {
  readonly name: string;
  readonly version: string;
  readonly program: string;
  readonly state_home: string;
  readonly profile: string;
  readonly corpus_root: string | null;
  readonly auth_dependencies: JsonObject;
}

export interface SignIn {
  readonly mode: string;
  readonly tenant_id?: string;
  readonly client_id?: string;
}

export interface StatusReport {
  readonly onboarding: OnboardingStatus & JsonObject;
  readonly install: Install;
  readonly server: JsonObject;
  readonly sign_in: SignIn;
  readonly data: DataReport;
  readonly corpus: CorpusReport;
  readonly directory_lookup: JsonObject;
  readonly authentication: AuthenticationReport;
}
