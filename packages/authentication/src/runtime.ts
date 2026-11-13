import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import type { PublicClientApplication } from "@azure/msal-node";
import type { AuthenticationIdentity, AuthenticationInput } from "./types.js";
import { cacheProtection } from "./configuration.js";

export interface AuthenticationRuntime {
  readonly app: PublicClientApplication;
  readonly interactionRequired: (error: unknown) => boolean;
  readonly accountUnavailable: (error: unknown) => boolean;
}

export async function createRuntime(input: AuthenticationInput, identity: AuthenticationIdentity): Promise<AuthenticationRuntime> {
  if (!cacheProtection()) throw new GatewayError("auth_platform_unsupported", "OS-protected authentication is currently available only on macOS and Windows.");
  try {
    const [msal, extensions] = await Promise.all([import("@azure/msal-node"), import("@azure/msal-node-extensions")]);
    await mkdir(identity.directory, { recursive: true, mode: 0o700 });
    const loggerOptions = { loggerCallback: () => undefined, piiLoggingEnabled: false };
    const persistence = process.platform === "darwin"
      ? await extensions.KeychainPersistence.create(join(identity.directory, input.settings.cache.signal_file), input.settings.cache.service, identity.partition, loggerOptions)
      : await extensions.FilePersistenceWithDataProtection.create(join(identity.directory, input.settings.cache.windows_file), extensions.DataProtectionScope.CurrentUser, undefined, loggerOptions);
    if (!await persistence.verifyPersistence()) throw new GatewayError("auth_cache_unavailable", "The OS-protected token cache could not be verified.");
    const app = new msal.PublicClientApplication({
      auth: { clientId: identity.clientId, authority: identity.authority },
      cache: { cachePlugin: new extensions.PersistenceCachePlugin(persistence) },
      system: { loggerOptions },
    });
    return {
      app,
      interactionRequired: (error) => error instanceof msal.InteractionRequiredAuthError,
      accountUnavailable: (error) => error instanceof msal.ClientAuthError && (
        error.errorCode === msal.ClientAuthErrorCodes.noAccountFound
        || error.errorCode === msal.ClientAuthErrorCodes.noAccountInSilentRequest
      ),
    };
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError("auth_cache_unavailable", "The OS-protected authentication runtime could not be initialized.");
  }
}

export async function openBrowser(input: AuthenticationInput, url: string): Promise<void> {
  const target = new URL(url);
  const authority = new URL(input.settings.authority_origin);
  if (target.protocol !== "https:" || target.origin !== authority.origin || target.username || target.password) {
    throw new GatewayError("auth_browser_refused", "The authentication browser destination is not permitted.");
  }
  const browser = input.settings.browser[process.platform];
  if (!browser) throw new GatewayError("auth_platform_unsupported", "A secure browser launcher is not configured for this platform.");
  await new Promise<void>((resolve, reject) => {
    execFile(browser.command, [...browser.arguments, target.href], { windowsHide: true, timeout: input.settings.login_timeout_ms }, (error) => {
      if (error) reject(new GatewayError("auth_browser_unavailable", "The system browser could not be opened."));
      else resolve();
    });
  });
}
