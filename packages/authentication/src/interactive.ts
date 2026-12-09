import type { AuthenticationResult } from "@azure/msal-node";
import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { authenticationConfig } from "./config.js";
import { cacheProtection, configuredIdentity, requireIdentity, scopesFor } from "./configuration.js";
import { bounded } from "./deadline.js";
import { refusal } from "./errors.js";
import { microsoftFailure } from "./failures.js";
import { readGrants, removeGrants, writeGrants } from "./grants.js";
import { checkResult } from "./result.js";
import { openBrowser } from "./runtime.js";
import { readSelection, removeSelection, writeSelection } from "./selection.js";
import type { InteractiveSession } from "./session.js";
import type { AccountSelection, AuthenticationInput, LoginOptions } from "./types.js";

const { errors, patterns } = authenticationConfig;
const prompts = authenticationConfig.login.prompts;
const placeholder = new RegExp(patterns.placeholder.source, patterns.placeholder.flags);

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(placeholder, (whole, name: string) => values[name] ?? whole);
}

function interactiveConsentOptions(input: AuthenticationInput, options: LoginOptions, scopes: string[]): { extraScopesToConsent?: string[] } {
  const staticConsent = scopes.some((scope) => scope.endsWith(authenticationConfig.login.default_scope_suffix));
  const extra = options.resource === undefined && !staticConsent
    ? (input.consent_scopes ?? []).filter((scope) => !scopes.includes(scope) && !scope.endsWith(authenticationConfig.login.default_scope_suffix))
    : [];
  return extra.length ? { extraScopesToConsent: extra } : {};
}

export function createInteractiveWorkflows(input: AuthenticationInput, session: InteractiveSession) {
  async function login(options: LoginOptions = {}): Promise<JsonObject> {
    return bounded((assertActive, deadline) => session.manage(assertActive, deadline, async () => {
      assertActive();
      const identity = requireIdentity(input);
      const resources = options.resource === undefined ? Object.keys(input.settings.resources) : [options.resource];
      if (!resources.length) throw refusal(errors.resources_missing);
      for (const resource of resources) scopesFor(input, resource);
      const current = await session.runtime(identity);
      assertActive();
      let selection: AccountSelection | undefined;
      const ready: JsonObject[] = [];
      const granted: Record<string, string[]> = {};
      const browser: JsonObject[] = [];
      for (const resource of resources) {
        assertActive();
        const scopes = scopesFor(input, resource);
        try {
          let result: AuthenticationResult | undefined;
          let silentFailure: JsonObject | undefined;
          if (selection) {
            try {
              const account = await session.resolveAccount(current, selection, session.generation());
              assertActive();
              result = await current.app.acquireTokenSilent({ scopes, account, ...(input.settings.resources[resource]?.optional === true ? { forceRefresh: true } : {}) });
              assertActive();
            } catch (error) {
              if (error instanceof GatewayError || !current.interactionRequired(error)) throw error;
              silentFailure = microsoftFailure(error);
            }
          }
          if (!result) {
            assertActive();
            const consentOptions = interactiveConsentOptions(input, options, scopes);
            browser.push({ resource, ...(silentFailure === undefined ? {} : { after_silent: silentFailure }) });
            result = await current.app.acquireTokenInteractive({
              scopes,
              ...consentOptions,
              ...(selection === undefined ? { prompt: options.consent ? prompts.consent : prompts.select_account } : selection.username ? { loginHint: selection.username } : {}),
              openBrowser: async (url) => {
                assertActive();
                await openBrowser(input, url);
              },
              successTemplate: input.settings.success_message,
              errorTemplate: input.settings.error_message,
            });
          }
          assertActive();
          selection = checkResult(result, identity, selection?.homeAccountId);
          await writeSelection(identity, selection);
          assertActive();
          session.pin(selection);
          if (result.account) session.seedAccount(current, selection, session.generation(), result.account);
          granted[resource] = Array.isArray(result.scopes) ? [...result.scopes] : [];
          session.keep(selection, resource, result);
          ready.push({ resource, ready: true });
        } catch (error) {
          if (error instanceof GatewayError) throw error;
          const failure = microsoftFailure(error);
          if (!selection) {
            const reason = Object.values(failure).join(errors.login_failed.reason_separator);
            throw new GatewayError(errors.login_failed.code, fill(errors.login_failed.message, { resource, failure: reason ? fill(errors.login_failed.failure, { reason }) : "" }), { resource, ...failure });
          }
          ready.push({ resource, ready: false, ...failure });
        }
      }
      const optional = (resource: string): boolean => input.settings.resources[resource]?.optional === true;
      if (selection && resources.some(optional)) {
        const kept = { ...await readGrants(identity, selection, input.settings.cache.metadata_max_bytes) };
        for (const resource of resources.filter(optional)) {
          if (granted[resource] === undefined) delete kept[resource];
          else kept[resource] = granted[resource];
        }
        await writeGrants(identity, selection, kept);
        assertActive();
      }
      return {
        complete: ready.every((entry) => entry.ready === true || optional(String(entry.resource))),
        account_selected: true,
        mode: input.mode,
        account: { username: selection?.username ?? "", tenant_id: identity.tenantId },
        resources: ready,
        granted_scopes: granted,
        browser_requests: browser,
        cache_protection: cacheProtection(),
      };
    }), input.settings.login_timeout_ms);
  }

  async function logout(): Promise<JsonObject> {
    return bounded((assertActive, deadline) => session.manage(assertActive, deadline, async () => {
      assertActive();
      const identity = configuredIdentity(input);
      if (!identity) return { removed: false, browser_sign_out: false };
      const selection = await readSelection(identity, input.settings.cache.metadata_max_bytes);
      assertActive();
      if (!selection) return { removed: false, browser_sign_out: false };
      const current = await session.runtime(identity);
      assertActive();
      try {
        const account = await current.app.getTokenCache().getAccountByHomeId(selection.homeAccountId);
        assertActive();
        if (account) await current.app.getTokenCache().removeAccount(account);
        assertActive();
        await removeSelection(identity);
        await removeGrants(identity);
        session.resetRuntime();
        return { removed: true, browser_sign_out: false };
      } catch (error) {
        if (error instanceof GatewayError) throw error;
        throw refusal(errors.logout_failed);
      }
    }), input.settings.token_timeout_ms);
  }

  return { login, logout };
}
