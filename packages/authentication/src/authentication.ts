import type { AuthenticationResult } from "@azure/msal-node";
import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { SelectedAccountCache } from "./accounts.js";
import { authenticationConfig } from "./config.js";
import { cacheProtection, configuredIdentity, requireIdentity, scopesFor } from "./configuration.js";
import { bounded } from "./deadline.js";
import { refusal } from "./errors.js";
import { inspectionRefusal, microsoftFailure } from "./failures.js";
import { MsalOperationLane } from "./operations.js";
import { createRuntime, openBrowser, type AuthenticationRuntime } from "./runtime.js";
import { readGrants, removeGrants, writeGrants } from "./grants.js";
import { readSelection, removeSelection, selectionKey, writeSelection } from "./selection.js";
import type { AccountSelection, Authentication, AuthenticationContext, AuthenticationIdentity, AuthenticationInput, Inspection, LoginOptions } from "./types.js";

const { errors, patterns } = authenticationConfig;
const prompts = authenticationConfig.login.prompts;
const tokenValidity = authenticationConfig.status.token_validity;
const placeholder = new RegExp(patterns.placeholder.source, patterns.placeholder.flags);

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(placeholder, (whole, name: string) => values[name] ?? whole);
}

function checkResult(result: AuthenticationResult, identity: AuthenticationIdentity, expectedAccount?: string): AccountSelection {
  const account = result.account;
  if (!account || account.tenantId.toLowerCase() !== identity.tenantId || result.tenantId.toLowerCase() !== identity.tenantId) {
    throw refusal(errors.tenant_mismatch);
  }
  if (expectedAccount !== undefined && account.homeAccountId !== expectedAccount) {
    throw refusal(errors.account_mismatch);
  }
  return {
    homeAccountId: account.homeAccountId,
    tenantId: identity.tenantId,
    clientId: identity.clientId,
    authority: identity.authority,
    username: account.username,
  };
}

function interactiveConsentOptions(input: AuthenticationInput, options: LoginOptions, scopes: string[]): { extraScopesToConsent?: string[] } {
  const staticConsent = scopes.some((scope) => scope.endsWith(authenticationConfig.login.default_scope_suffix));
  const extra = options.resource === undefined && !staticConsent
    ? (input.consent_scopes ?? []).filter((scope) => !scopes.includes(scope) && !scope.endsWith(authenticationConfig.login.default_scope_suffix))
    : [];
  return extra.length ? { extraScopesToConsent: extra } : {};
}

export function createAuthentication(suppliedInput: AuthenticationInput): Authentication {
  const input: AuthenticationInput = structuredClone(suppliedInput);
  const accounts = new SelectedAccountCache();
  const cacheOperations = new MsalOperationLane();
  if (!Number.isSafeInteger(input.settings.silent_acquire_attempts) || input.settings.silent_acquire_attempts < 1) {
    throw refusal(errors.attempts_invalid);
  }
  let runtimePromise: Promise<AuthenticationRuntime> | undefined;
  let pinnedSelection: string | undefined;
  let managementActive = false;
  let selectionGeneration = 0;
  const grants = new Map<string, readonly string[]>();
  const grantKey = (selection: string, resource: string): string => JSON.stringify([selection, resource]);
  const keep = (selection: AccountSelection, resource: string, result: AuthenticationResult): void => {
    if (Array.isArray(result.scopes)) grants.set(grantKey(selectionKey(selection), resource), Object.freeze([...result.scopes]));
  };

  function runtime(identity: AuthenticationIdentity): Promise<AuthenticationRuntime> {
    if (!runtimePromise) {
      const pending: Promise<AuthenticationRuntime> = createRuntime(input, identity).catch((error: unknown) => {
        if (runtimePromise === pending) {
          runtimePromise = undefined;
          accounts.clear();
        }
        throw error;
      });
      runtimePromise = pending;
    }
    return runtimePromise;
  }

  async function manage<T>(assertActive: () => void, deadline: AbortSignal, action: () => Promise<T>): Promise<T> {
    return cacheOperations.run(deadline, async () => {
      assertActive();
      managementActive = true;
      selectionGeneration += 1;
      accounts.clear();
      grants.clear();
      try {
        return await action();
      } finally {
        managementActive = false;
      }
    });
  }

  async function selectedAccount(identity: AuthenticationIdentity, assertActive: () => void, generation: number): Promise<{ selection: AccountSelection; assertSelection: () => void }> {
    const selection = await readSelection(identity, input.settings.cache.metadata_max_bytes);
    assertActive();
    if (managementActive || selectionGeneration !== generation) {
      throw refusal(errors.selection_changed);
    }
    if (!selection) throw refusal(errors.login_required);
    const key = selectionKey(selection);
    if (pinnedSelection !== undefined && pinnedSelection !== key) {
      throw refusal(errors.account_changed);
    }
    pinnedSelection = key;
    return {
      selection,
      assertSelection: () => {
        assertActive();
        if (managementActive || selectionGeneration !== generation || pinnedSelection !== key) {
          throw refusal(errors.selection_changed);
        }
      },
    };
  }

  async function context(signal?: AbortSignal): Promise<AuthenticationContext> {
    return bounded(async (assertActive) => {
      assertActive();
      if (managementActive) {
        throw refusal(errors.operation_in_progress);
      }
      const generation = selectionGeneration;
      const identity = requireIdentity(input);
      const selected = await selectedAccount(identity, assertActive, generation);
      selected.assertSelection();
      return Object.freeze({ tenant_id: identity.tenantId, account_id: selected.selection.homeAccountId });
    }, input.settings.token_timeout_ms, signal);
  }

  async function acquire(resource: string, signal?: AbortSignal): Promise<string> {
    return bounded(async (assertActive, deadline) => {
      assertActive();
      if (managementActive) {
        throw refusal(errors.operation_in_progress);
      }
      const generation = selectionGeneration;
      const identity = requireIdentity(input);
      const scopes = scopesFor(input, resource);
      const { selection, assertSelection } = await selectedAccount(identity, assertActive, generation);
      return cacheOperations.run(deadline, async () => {
        assertSelection();
        const current = await runtime(identity);
        assertSelection();
        for (let attempt = 0; attempt < input.settings.silent_acquire_attempts; attempt += 1) {
          assertSelection();
          try {
            const account = await accounts.resolve(current, selection, generation);
            assertSelection();
            const result = await current.app.acquireTokenSilent({ scopes, account });
            assertSelection();
            checkResult(result, identity, selection.homeAccountId);
            if (!result.accessToken) throw refusal(errors.token_missing);
            keep(selection, resource, result);
            return result.accessToken;
          } catch (error) {
            assertSelection();
            const missing = current.accountUnavailable(error) || (error instanceof GatewayError && error.code === errors.login_required.code);
            const interaction = current.interactionRequired(error);
            if (missing) accounts.invalidate(current, selection, generation);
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
      assertActive();
      if (managementActive) throw refusal(errors.operation_in_progress);
      const generation = selectionGeneration;
      return cacheOperations.run(deadline, async () => {
        assertActive();
        const current = await runtime(identity);
        assertActive();
        try {
          const account = await accounts.resolve(current, selection, generation);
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

  async function login(options: LoginOptions = {}): Promise<JsonObject> {
    return bounded((assertActive, deadline) => manage(assertActive, deadline, async () => {
      assertActive();
      const identity = requireIdentity(input);
      const resources = options.resource === undefined ? Object.keys(input.settings.resources) : [options.resource];
      if (!resources.length) throw refusal(errors.resources_missing);
      for (const resource of resources) scopesFor(input, resource);
      const current = await runtime(identity);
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
              const account = await accounts.resolve(current, selection, selectionGeneration);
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
          pinnedSelection = selectionKey(selection);
          if (result.account) accounts.seed(current, selection, selectionGeneration, result.account);
          granted[resource] = Array.isArray(result.scopes) ? [...result.scopes] : [];
          keep(selection, resource, result);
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

  async function status(): Promise<JsonObject> {
    const identity = configuredIdentity(input);
    if (!identity) return { configured: false, account_selected: false, mode: input.mode, platform: process.platform };
    const selection = await readSelection(identity, input.settings.cache.metadata_max_bytes);
    return {
      configured: true,
      account_selected: selection !== undefined,
      mode: input.mode,
      platform: process.platform,
      cache_protection: cacheProtection(),
      token_validity: tokenValidity.not_checked,
      ...(selection ? { account: { username: selection.username, tenant_id: selection.tenantId } } : {}),
      optional_resources: await optionalGrants(),
    };
  }

  async function optionalGrants(): Promise<Record<string, string[]>> {
    const identity = configuredIdentity(input);
    const names = Object.keys(input.settings.resources).filter((resource) => input.settings.resources[resource]?.optional === true);
    if (!identity || !names.length) return {};
    const selection = await readSelection(identity, input.settings.cache.metadata_max_bytes);
    if (!selection) return {};
    const recorded = await readGrants(identity, selection, input.settings.cache.metadata_max_bytes);
    return Object.fromEntries(names.filter((resource) => recorded[resource] !== undefined).map((resource) => [resource, [...recorded[resource]!]]));
  }

  async function logout(): Promise<JsonObject> {
    return bounded((assertActive, deadline) => manage(assertActive, deadline, async () => {
      assertActive();
      const identity = configuredIdentity(input);
      if (!identity) return { removed: false, browser_sign_out: false };
      const selection = await readSelection(identity, input.settings.cache.metadata_max_bytes);
      assertActive();
      if (!selection) return { removed: false, browser_sign_out: false };
      const current = await runtime(identity);
      assertActive();
      try {
        const account = await current.app.getTokenCache().getAccountByHomeId(selection.homeAccountId);
        assertActive();
        if (account) await current.app.getTokenCache().removeAccount(account);
        assertActive();
        await removeSelection(identity);
        await removeGrants(identity);
        accounts.clear();
        runtimePromise = undefined;
        return { removed: true, browser_sign_out: false };
      } catch (error) {
        if (error instanceof GatewayError) throw error;
        throw refusal(errors.logout_failed);
      }
    }), input.settings.token_timeout_ms);
  }

  function granted(resource: string): readonly string[] | undefined {
    return pinnedSelection === undefined ? undefined : grants.get(grantKey(pinnedSelection, resource));
  }

  return Object.freeze({ acquire, context, login, status, logout, granted, optional: optionalGrants, inspect });
}
