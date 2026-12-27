import type { JsonObject } from "@spotultra/gateway-core";
import { createAzureCliWorkflows } from "./azure-cli/workflows.js";
import { authenticationConfig } from "./config.js";
import { cacheProtection, configuredIdentity } from "./configuration.js";
import { readGrants } from "./grants.js";
import { createInteractiveWorkflows } from "./interactive.js";
import { readSelection } from "./selection.js";
import { createSession } from "./session.js";
import { createSilentWorkflows } from "./silent.js";
import type { Authentication, AuthenticationInput } from "./types.js";

const tokenValidity = authenticationConfig.status.token_validity;

export function createAuthentication(suppliedInput: AuthenticationInput): Authentication {
  const input: AuthenticationInput = structuredClone(suppliedInput);
  const session = createSession(input);
  const azureCli = input.mode === authenticationConfig.login.modes.azure_cli;
  const { context, ...silent } = createSilentWorkflows(input, session);
  const { acquire, inspect, login, logout } = azureCli
    ? createAzureCliWorkflows(input, session)
    : { ...silent, ...createInteractiveWorkflows(input, session) };

  async function status(): Promise<JsonObject> {
    const identity = configuredIdentity(input);
    if (!identity) return { configured: false, account_selected: false, mode: input.mode, platform: process.platform };
    const selection = await readSelection(identity, input.settings.cache.metadata_max_bytes);
    return {
      configured: true,
      account_selected: selection !== undefined,
      mode: input.mode,
      platform: process.platform,
      cache_protection: azureCli ? authenticationConfig.azureCli.protection : cacheProtection(),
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

  return Object.freeze({ acquire, context, login, status, logout, granted: session.granted, optional: optionalGrants, inspect });
}
