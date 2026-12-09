import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import type { PublicClientApplication } from "@azure/msal-node";
import type { AuthenticationIdentity, AuthenticationInput } from "./types.js";
import { authenticationConfig } from "./config.js";
import { cacheProtection } from "./configuration.js";
import { refusal } from "./errors.js";

const { errors, files, platforms } = authenticationConfig;

export interface AuthenticationRuntime {
  readonly app: PublicClientApplication;
  readonly interactionRequired: (error: unknown) => boolean;
  readonly accountUnavailable: (error: unknown) => boolean;
}

export async function createRuntime(input: AuthenticationInput, identity: AuthenticationIdentity): Promise<AuthenticationRuntime> {
  if (!cacheProtection()) throw refusal(errors.platform_unsupported);
  try {
    const [msal, extensions] = await Promise.all([import("@azure/msal-node"), import("@azure/msal-node-extensions")]);
    await mkdir(identity.directory, { recursive: true, mode: files.directory_mode });
    const loggerOptions = { loggerCallback: () => undefined, piiLoggingEnabled: false };
    const persistence = process.platform === platforms.names.macos
      ? await extensions.KeychainPersistence.create(join(identity.directory, input.settings.cache.signal_file), input.settings.cache.service, identity.partition, loggerOptions)
      : await extensions.FilePersistenceWithDataProtection.create(join(identity.directory, input.settings.cache.windows_file), extensions.DataProtectionScope.CurrentUser, undefined, loggerOptions);
    if (!await persistence.verifyPersistence()) throw refusal(errors.cache_unverified);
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
    throw refusal(errors.runtime_unavailable);
  }
}
