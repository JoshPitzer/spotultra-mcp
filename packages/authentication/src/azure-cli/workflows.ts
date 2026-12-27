import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { authenticationConfig } from "../config.js";
import { configuredIdentity, requireIdentity, scopesFor } from "../configuration.js";
import { bounded } from "../deadline.js";
import { refusal } from "../errors.js";
import { recordGrants } from "../granted.js";
import { removeGrants } from "../grants.js";
import { readSelection, removeSelection, selectionKey, writeSelection } from "../selection.js";
import type { AzureCliSession } from "../session.js";
import { fill } from "../text.js";
import type { AccountSelection, AuthenticationIdentity, AuthenticationInput, Inspection, LoginOptions } from "../types.js";
import { requestToken } from "./command.js";
import type { AzureCliToken } from "./token.js";

const { azureCli, errors } = authenticationConfig;

function requireAccount(expected: AccountSelection, found: AccountSelection): void {
  if (selectionKey(expected) === selectionKey(found)) return;
  const { code, message } = errors.azure_cli_account_changed;
  throw new GatewayError(code, fill(message, { expected: expected.username, found: found.username, tenant: expected.tenantId }));
}

export function createAzureCliWorkflows(input: AuthenticationInput, session: AzureCliSession) {
  const settings = input.settings.azure_cli;
  const tokens = new Map<string, AzureCliToken>();

  function held(key: string): string | undefined {
    const token = tokens.get(key);
    return token !== undefined && token.expiresAt - settings.refresh_margin_ms > Date.now() ? token.value : undefined;
  }

  async function acquire(resource: string, signal?: AbortSignal): Promise<string> {
    return bounded(async (assertActive, deadline) => {
      const generation = session.begin(assertActive);
      const identity = requireIdentity(input);
      const scopes = scopesFor(input, resource);
      const { selection, assertSelection } = await session.selectedAccount(identity, assertActive, generation);
      const key = JSON.stringify([selectionKey(selection), resource]);
      return held(key) ?? session.run(deadline, async () => {
        assertSelection();
        const kept = held(key);
        if (kept !== undefined) return kept;
        const token = await requestToken(settings, identity, scopes, deadline);
        assertSelection();
        requireAccount(selection, token.selection);
        tokens.set(key, token);
        return token.value;
      });
    }, input.settings.token_timeout_ms, signal);
  }

  async function readResources(identity: AuthenticationIdentity, resources: readonly string[], deadline: AbortSignal) {
    let selection: AccountSelection | undefined;
    const ready: JsonObject[] = [];
    const granted: Record<string, readonly string[]> = {};
    for (const resource of resources) {
      let token: AzureCliToken;
      try {
        token = await requestToken(settings, identity, scopesFor(input, resource), deadline);
      } catch (error) {
        if (selection === undefined || !(error instanceof GatewayError)) throw error;
        ready.push({ resource, ready: false, message: error.message, ...error.details });
        continue;
      }
      if (selection !== undefined) requireAccount(selection, token.selection);
      selection = token.selection;
      granted[resource] = token.scopes;
      ready.push({ resource, ready: true });
    }
    if (selection === undefined) throw refusal(errors.resources_missing);
    return { selection, ready, granted };
  }

  async function login(options: LoginOptions): Promise<JsonObject> {
    if (options.consent === true) throw refusal(errors.azure_cli_consent_unsupported);
    return bounded((assertActive, deadline) => session.manage(assertActive, deadline, async () => {
      const identity = requireIdentity(input);
      const resources = options.resource === undefined ? Object.keys(input.settings.resources) : [options.resource];
      const { selection, ready, granted } = await readResources(identity, resources, deadline);
      assertActive();
      tokens.clear();
      await writeSelection(identity, selection);
      session.pin(selection);
      await recordGrants(input, identity, selection, resources, granted);
      assertActive();
      return {
        complete: ready.every((entry) => entry.ready === true || input.settings.resources[String(entry.resource)]?.optional === true),
        account_selected: true,
        mode: input.mode,
        account: { username: selection.username, tenant_id: identity.tenantId },
        resources: ready,
        granted_scopes: Object.fromEntries(Object.entries(granted).map(([resource, scopes]) => [resource, [...scopes]])),
        browser_requests: [],
        cache_protection: azureCli.protection,
      };
    }), input.settings.login_timeout_ms);
  }

  async function logout(): Promise<JsonObject> {
    return bounded((assertActive, deadline) => session.manage(assertActive, deadline, async () => {
      const identity = configuredIdentity(input);
      const selection = identity && await readSelection(identity, input.settings.cache.metadata_max_bytes);
      assertActive();
      tokens.clear();
      if (!identity || !selection) return { removed: false, browser_sign_out: false };
      await removeSelection(identity);
      await removeGrants(identity);
      return { removed: true, browser_sign_out: false };
    }), input.settings.token_timeout_ms);
  }

  async function inspect(): Promise<Inspection> {
    return { refused: "not_configured" };
  }

  return { acquire, login, logout, inspect };
}
