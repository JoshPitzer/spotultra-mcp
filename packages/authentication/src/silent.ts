import { GatewayError } from "@spotultra/gateway-core";
import { authenticationConfig } from "./config.js";
import { configuredIdentity, requireIdentity, scopesFor } from "./configuration.js";
import { bounded } from "./deadline.js";
import { refusal } from "./errors.js";
import { inspectionRefusal } from "./failures.js";
import { checkResult } from "./result.js";
import { readSelection } from "./selection.js";
import type { SilentSession } from "./session.js";
import type { AuthenticationContext, AuthenticationInput, Inspection } from "./types.js";

const { errors } = authenticationConfig;

export function createSilentWorkflows(input: AuthenticationInput, session: SilentSession) {
  async function context(signal?: AbortSignal): Promise<AuthenticationContext> {
    return bounded(async (assertActive) => {
      const generation = session.begin(assertActive);
      const identity = requireIdentity(input);
      const selected = await session.selectedAccount(identity, assertActive, generation);
      selected.assertSelection();
      return Object.freeze({ tenant_id: identity.tenantId, account_id: selected.selection.homeAccountId });
    }, input.settings.token_timeout_ms, signal);
  }

  async function acquire(resource: string, signal?: AbortSignal): Promise<string> {
    return bounded(async (assertActive, deadline) => {
      const generation = session.begin(assertActive);
      const identity = requireIdentity(input);
      const scopes = scopesFor(input, resource);
      const { selection, assertSelection } = await session.selectedAccount(identity, assertActive, generation);
      return session.run(deadline, async () => {
        assertSelection();
        const current = await session.runtime(identity);
        assertSelection();
        for (let attempt = 0; attempt < input.settings.silent_acquire_attempts; attempt += 1) {
          assertSelection();
          try {
            const account = await session.resolveAccount(current, selection, generation);
            assertSelection();
            const result = await current.app.acquireTokenSilent({ scopes, account });
            assertSelection();
            checkResult(result, identity, selection.homeAccountId);
            if (!result.accessToken) throw refusal(errors.token_missing);
            session.keep(selection, resource, result);
            return result.accessToken;
          } catch (error) {
            assertSelection();
            const missing = current.accountUnavailable(error) || (error instanceof GatewayError && error.code === errors.login_required.code);
            const interaction = current.interactionRequired(error);
            if (missing) session.invalidateAccount(current, selection, generation);
            if ((missing || interaction) && attempt + 1 < input.settings.silent_acquire_attempts) continue;
            if (error instanceof GatewayError) throw error;
            if (missing) throw refusal(errors.account_unavailable);
            if (interaction) throw refusal(errors.interaction_required);
            throw refusal(errors.token_unavailable);
          }
        }
        throw refusal(errors.token_unavailable);
      });
    }, input.settings.token_timeout_ms, signal);
  }

  async function inspect(scopes: readonly string[], signal?: AbortSignal): Promise<Inspection> {
    const identity = configuredIdentity(input);
    if (!identity) return { refused: "not_configured" };
    const selection = await readSelection(identity, input.settings.cache.metadata_max_bytes);
    if (!selection) return { refused: "not_signed_in" };
    return bounded(async (assertActive, deadline) => {
      const generation = session.begin(assertActive);
      return session.run(deadline, async () => {
        assertActive();
        const current = await session.runtime(identity);
        assertActive();
        try {
          const account = await session.resolveAccount(current, selection, generation);
          assertActive();
          const result = await current.app.acquireTokenSilent({ scopes: [...scopes], account, forceRefresh: true });
          assertActive();
          checkResult(result, identity, selection.homeAccountId);
          return { granted: Array.isArray(result.scopes) ? [...result.scopes] : [] };
        } catch (error) {
          if (error instanceof GatewayError && error.code !== errors.login_required.code) throw error;
          if (error instanceof GatewayError) return { refused: "account_unavailable" };
          return inspectionRefusal(current, error);
        }
      });
    }, input.settings.token_timeout_ms, signal);
  }

  return { context, acquire, inspect };
}
