import type { ConfidentialClientApplication } from "@azure/msal-node";
import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { authenticationConfig } from "../config.js";
import { bounded } from "../deadline.js";
import { refusal } from "../errors.js";
import { applicationConfig } from "./config.js";
import { applicationIdentity, applicationScopes, requireApplicationConfiguration } from "./configuration.js";
import { createApplicationRuntime } from "./runtime.js";
import type { ApplicationAuthentication, ApplicationAuthenticationContext, ApplicationAuthenticationInput } from "./types.js";

const { errors } = applicationConfig;
const kinds = applicationConfig.status;

export function createApplicationAuthentication(supplied: ApplicationAuthenticationInput): ApplicationAuthentication {
  const input = structuredClone(supplied);
  const identity = applicationIdentity(input);
  let runtime: Promise<ConfidentialClientApplication> | undefined;

  async function acquire(resource: string, signal?: AbortSignal): Promise<string> {
    return bounded(async (assertActive) => {
      requireApplicationConfiguration(input);
      if (!identity) throw refusal(errors.identity_required);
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
        if (!result?.accessToken) throw refusal(errors.token_missing);
        const authority = new URL(result.authority);
        const expectedAuthority = new URL(identity.authority);
        if ((result.tenantId && result.tenantId.toLowerCase() !== identity.tenant_id)
          || authority.origin !== expectedAuthority.origin || authority.pathname.split(authenticationConfig.authority.path_separator)[1]?.toLowerCase() !== identity.tenant_id) {
          throw refusal(errors.tenant_mismatch);
        }
        return result.accessToken;
      } catch (error) {
        assertActive();
        if (error instanceof GatewayError) throw error;
        throw refusal(errors.token_unavailable);
      }
    }, input.settings.token_timeout_ms, signal);
  }

  function context(): ApplicationAuthenticationContext | undefined {
    return identity === undefined ? undefined : Object.freeze({ tenant_id: identity.tenant_id, client_id: identity.client_id });
  }

  function status(): JsonObject {
    return {
      configured: identity !== undefined,
      identity_kind: kinds.identity_kinds.application,
      token_validity: authenticationConfig.status.token_validity.not_checked,
      ...(identity === undefined ? {} : { tenant_id: identity.tenant_id, client_id: identity.client_id }),
      ...(input.configuration === undefined ? {} : { credential_kind: input.configuration.certificate ? kinds.credential_kinds.certificate : kinds.credential_kinds.environment_reference }),
    };
  }

  return Object.freeze({ acquire, context, status });
}
