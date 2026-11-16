import type { AuthenticationResult } from "@azure/msal-node";
import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { SelectedAccountCache } from "./accounts.js";
import { cacheProtection, configuredIdentity, requireIdentity, scopesFor } from "./configuration.js";
import { bounded } from "./deadline.js";
import { MsalOperationLane } from "./operations.js";
import { createRuntime, openBrowser, type AuthenticationRuntime } from "./runtime.js";
import { readGrants, removeGrants, writeGrants } from "./grants.js";
import { readSelection, removeSelection, selectionKey, writeSelection } from "./selection.js";
import type { AccountSelection, Authentication, AuthenticationContext, AuthenticationIdentity, AuthenticationInput, LoginOptions } from "./types.js";

function microsoftFailure(error: unknown): JsonObject {
  if (!(error instanceof Error)) return {};
  const code = "errorCode" in error && typeof error.errorCode === "string" && /^[A-Za-z0-9_.]{1,64}$/u.test(error.errorCode) ? error.errorCode : undefined;
  const text = "errorMessage" in error && typeof error.errorMessage === "string" ? error.errorMessage : error.message;
  const service = /AADSTS\d{1,10}/u.exec(text)?.[0];
  return { ...(code === undefined ? {} : { microsoft_error: code }), ...(service === undefined ? {} : { microsoft_code: service }) };
}

function checkResult(result: AuthenticationResult, identity: AuthenticationIdentity, expectedAccount?: string): AccountSelection {
  const account = result.account;
  if (!account || account.tenantId.toLowerCase() !== identity.tenantId || result.tenantId.toLowerCase() !== identity.tenantId) {
    throw new GatewayError("auth_tenant_mismatch", "Microsoft sign-in returned a different tenant.");
  }
  if (expectedAccount !== undefined && account.homeAccountId !== expectedAccount) {
    throw new GatewayError("auth_account_mismatch", "Microsoft sign-in returned a different account.");
  }
  return {
    homeAccountId: account.homeAccountId,
    tenantId: identity.tenantId,
    clientId: identity.clientId,
    authority: identity.authority,
    username: account.username,
  };
}

export function createAuthentication(suppliedInput: AuthenticationInput): Authentication {
  const input: AuthenticationInput = structuredClone(suppliedInput);
  const accounts = new SelectedAccountCache();
  const cacheOperations = new MsalOperationLane();
  if (!Number.isSafeInteger(input.settings.silent_acquire_attempts) || input.settings.silent_acquire_attempts < 1) {
    throw new GatewayError("auth_configuration_invalid", "Silent acquisition attempts must be configured as a positive integer.");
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
      throw new GatewayError("auth_selection_changed", "Authentication selection changed during the request. Retry after the explicit operation finishes.");
    }
    if (!selection) throw new GatewayError("auth_login_required", "Sign in explicitly before using authenticated Microsoft upstreams.");
    const key = selectionKey(selection);
    if (pinnedSelection !== undefined && pinnedSelection !== key) {
      throw new GatewayError("auth_selection_changed", "The selected account changed; restart the gateway before continuing.");
    }
    pinnedSelection = key;
    return {
      selection,
      assertSelection: () => {
        assertActive();
        if (managementActive || selectionGeneration !== generation || pinnedSelection !== key) {
          throw new GatewayError("auth_selection_changed", "Authentication selection changed during the request. Retry after the explicit operation finishes.");
        }
      },
    };
  }

  async function context(signal?: AbortSignal): Promise<AuthenticationContext> {
    return bounded(async (assertActive) => {
      assertActive();
      if (managementActive) {
        throw new GatewayError("auth_operation_in_progress", "An explicit sign-in or sign-out is in progress. Retry after it finishes.");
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
        throw new GatewayError("auth_operation_in_progress", "An explicit sign-in or sign-out is in progress. Retry after it finishes.");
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
            if (!result.accessToken) throw new GatewayError("auth_login_required", "Microsoft did not return an access token; sign in again.");
            keep(selection, resource, result);
            return result.accessToken;
          } catch (error) {
            assertSelection();
            const missing = current.accountUnavailable(error) || (error instanceof GatewayError && error.code === "auth_login_required");
            const interaction = current.interactionRequired(error);
            if (missing) accounts.invalidate(current, selection, generation);
            if ((missing || interaction) && attempt + 1 < input.settings.silent_acquire_attempts) continue;
            if (error instanceof GatewayError) throw error;
            if (missing) throw new GatewayError("auth_login_required", "The selected account is no longer available. Sign in explicitly before continuing.");
            if (interaction) throw new GatewayError("auth_login_required", "Microsoft requires an explicit browser sign-in or consent.");
            throw new GatewayError("auth_token_unavailable", "Microsoft authentication could not acquire the requested token.");
          }
        }
        throw new GatewayError("auth_token_unavailable", "Microsoft authentication could not acquire the requested token.");
      });
    }, input.settings.token_timeout_ms, signal);
  }

  async function login(options: LoginOptions = {}): Promise<JsonObject> {
    return bounded((assertActive, deadline) => manage(assertActive, deadline, async () => {
      assertActive();
      const identity = requireIdentity(input);
      const resources = options.resource === undefined ? Object.keys(input.settings.resources) : [options.resource];
      if (!resources.length) throw new GatewayError("auth_configuration_invalid", "No authentication resources are configured.");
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
              result = await current.app.acquireTokenSilent({ scopes, account });
              assertActive();
            } catch (error) {
              if (error instanceof GatewayError || !current.interactionRequired(error)) throw error;
              silentFailure = microsoftFailure(error);
            }
          }
          if (!result) {
            assertActive();
            const extra = (input.consent_scopes ?? []).filter((scope) => !scopes.includes(scope));
            browser.push({ resource, ...(silentFailure === undefined ? {} : { after_silent: silentFailure }) });
            result = await current.app.acquireTokenInteractive({
              scopes,
              ...(extra.length ? { extraScopesToConsent: extra } : {}),
              ...(selection === undefined ? { prompt: options.consent ? "consent" : "select_account" } : selection.username ? { loginHint: selection.username } : {}),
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
            const reason = Object.values(failure).join(" ");
            throw new GatewayError("auth_login_failed", `Microsoft browser sign-in for ${resource} did not complete successfully${reason ? ` (${reason})` : ""}.`, { resource, ...failure });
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
      token_validity: "not_checked",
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
        throw new GatewayError("auth_logout_failed", "The selected account could not be removed from the protected cache.");
      }
    }), input.settings.token_timeout_ms);
  }

  function granted(resource: string): readonly string[] | undefined {
    return pinnedSelection === undefined ? undefined : grants.get(grantKey(pinnedSelection, resource));
  }

  return Object.freeze({ acquire, context, login, status, logout, granted, optional: optionalGrants });
}
