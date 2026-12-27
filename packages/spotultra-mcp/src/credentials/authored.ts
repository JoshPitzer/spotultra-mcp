import type { ApplicationAuthentication, Authentication } from "@spotultra/authentication";
import { GatewayError } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { fill } from "../configuration/text.js";
import { programFor } from "../shared/launcher.js";
import { lookupScopes } from "./policy.js";

export interface InvocationIdentity {
  readonly tenant_id: string;
  readonly account_id: string;
}

export interface CredentialFunctions {
  acquire(resource: string, context: InvocationIdentity, signal?: AbortSignal): Promise<string>;
  granted(resource: string, context: InvocationIdentity): Promise<readonly string[] | "unnamed" | undefined>;
  optional(resource: string): Promise<readonly string[] | undefined>;
  acquireApplication(resource: string, context: InvocationIdentity, signal?: AbortSignal): Promise<string>;
}

interface CredentialServer {
  failure(code: string, message: string): Error;
}

export interface AuthoredCredentialAdapter {
  invocationFor(selected: CredentialServer): (signal?: AbortSignal) => Promise<InvocationIdentity>;
  credentialsFor(selected: CredentialServer): CredentialFunctions;
}

interface AuthoredCredentialAdapterInput {
  readonly authentication: Pick<Authentication, "context" | "acquire" | "granted" | "optional">;
  readonly applicationAuthentication: Pick<ApplicationAuthentication, "context" | "acquire">;
  readonly configuration: ApplicationConfiguration;
}

export function createAuthoredCredentialAdapter({ authentication, applicationAuthentication, configuration }: AuthoredCredentialAdapterInput): AuthoredCredentialAdapter {
  const failures = configuration.settings.authored_composition.errors;

  const tokenMessages = failures.token_unavailable.mode_messages;

  function serverError(selected: CredentialServer, error: unknown): never {
    if (error instanceof GatewayError) throw selected.failure(error.code, error.message);
    throw selected.failure(failures.identity_unavailable.code, failures.identity_unavailable.message);
  }

  function tokenError(selected: CredentialServer, resource: string, error: unknown): never {
    const { code, message: reason } = error instanceof GatewayError ? error : failures.identity_unavailable;
    throw selected.failure(code, fill(tokenMessages[configuration.authentication.mode] ?? failures.token_unavailable.message, { resource, reason, program: programFor(configuration) }));
  }

  function invocationFor(selected: CredentialServer): (signal?: AbortSignal) => Promise<InvocationIdentity> {
    return async (signal) => {
      try { return await authentication.context(signal); }
      catch (error) { return serverError(selected, error); }
    };
  }

  function credentialsFor(selected: CredentialServer): CredentialFunctions {
    const invocation = invocationFor(selected);
    const changed = (error: { readonly code: string; readonly message: string }): Error => selected.failure(error.code, error.message);
    const same = (current: InvocationIdentity, context: InvocationIdentity): boolean => current.tenant_id === context.tenant_id && current.account_id === context.account_id;
    return {
      async acquire(resource, context, signal) {
        if (!same(await invocation(signal), context)) throw changed(failures.account_changed);
        let token: string;
        try { token = await authentication.acquire(resource, signal); }
        catch (error) { return tokenError(selected, resource, error); }
        if (!same(await invocation(signal), context)) throw changed(failures.account_changed_during_token);
        return token;
      },
      async granted(resource, context) {
        if (configuration.settings.sign_in_scopes.unnamed_modes.includes(configuration.authentication.mode)) return "unnamed";
        if (configuration.sign_in.consent_scopes.length === 0) return undefined;
        if (!same(await invocation(), context)) return undefined;
        return authentication.granted(resource);
      },
      async optional(resource) {
        const recorded = (await authentication.optional())[resource];
        if (resource !== configuration.settings.directory_lookup.resource) return recorded;
        const scopes = lookupScopes(configuration, recorded);
        return scopes.length ? scopes : undefined;
      },
      async acquireApplication(resource, context, signal) {
        if (!same(await invocation(signal), context)) throw changed(failures.account_changed_for_application);
        const application = applicationAuthentication.context();
        if (application !== undefined && application.tenant_id !== context.tenant_id) throw changed(failures.application_tenant_mismatch);
        let token: string;
        try { token = await applicationAuthentication.acquire(resource, signal); }
        catch (error) { return serverError(selected, error); }
        if (!same(await invocation(signal), context)) throw changed(failures.account_changed_during_application_token);
        return token;
      },
    };
  }

  return { invocationFor, credentialsFor };
}
