import type { ConfidentialClientApplication } from "@azure/msal-node";
import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { bounded } from "../deadline.js";
import { applicationIdentity, applicationScopes, requireApplicationConfiguration } from "./configuration.js";
import { createApplicationRuntime } from "./runtime.js";
import type { ApplicationAuthentication, ApplicationAuthenticationContext, ApplicationAuthenticationInput } from "./types.js";

export function createApplicationAuthentication(supplied: ApplicationAuthenticationInput): ApplicationAuthentication {
  const input = structuredClone(supplied);
  const identity = applicationIdentity(input);
  let runtime: Promise<ConfidentialClientApplication> | undefined;

  async function acquire(resource: string, signal?: AbortSignal): Promise<string> {
    return bounded(async (assertActive) => {
      requireApplicationConfiguration(input);
      if (!identity) throw new GatewayError("application_auth_configuration_required", "Configure an application identity before using this operation.");
      const scopes = applicationScopes(input, resource);
      assertActive();
      if (!runtime) {
        const pending = createApplicationRuntime(input, identity, assertActive).catch((error: unknown) => {
          if (runtime === pending) runtime = undefined;
          throw error;
        });
        runtime = pending;
      }
      try {
        const app = await runtime;
        assertActive();
        const result = await app.acquireTokenByClientCredential({ scopes });
        assertActive();
        if (!result?.accessToken) throw new GatewayError("application_auth_token_unavailable", "Microsoft did not return an application access token.");
        const authority = new URL(result.authority);
        const expectedAuthority = new URL(identity.authority);
        if ((result.tenantId && result.tenantId.toLowerCase() !== identity.tenant_id)
          || authority.origin !== expectedAuthority.origin || authority.pathname.split("/")[1]?.toLowerCase() !== identity.tenant_id) {
          throw new GatewayError("application_auth_tenant_mismatch", "Microsoft application authentication returned a different tenant.");
        }
        return result.accessToken;
      } catch (error) {
        assertActive();
        if (error instanceof GatewayError) throw error;
        throw new GatewayError("application_auth_token_unavailable", "Microsoft authentication could not acquire the requested application token.");
      }
    }, input.settings.token_timeout_ms, signal);
  }

  function context(): ApplicationAuthenticationContext | undefined {
    return identity === undefined ? undefined : Object.freeze({ tenant_id: identity.tenant_id, client_id: identity.client_id });
  }

  function status(): JsonObject {
    return {
      configured: identity !== undefined,
      identity_kind: "application",
      token_validity: "not_checked",
      ...(identity === undefined ? {} : { tenant_id: identity.tenant_id, client_id: identity.client_id }),
      ...(input.configuration === undefined ? {} : { credential_kind: input.configuration.certificate ? "certificate" : "environment_reference" }),
    };
  }

  return Object.freeze({ acquire, context, status });
}
