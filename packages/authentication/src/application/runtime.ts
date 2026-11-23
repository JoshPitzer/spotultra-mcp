import type { ConfidentialClientApplication } from "@azure/msal-node";
import { GatewayError } from "@spotultra/gateway-core";
import { refusal } from "../errors.js";
import { applicationConfig } from "./config.js";
import type { ApplicationAuthenticationInput } from "./types.js";
import type { ApplicationIdentity } from "./configuration.js";
import { applicationCredential } from "./credentials.js";

export async function createApplicationRuntime(input: ApplicationAuthenticationInput, identity: ApplicationIdentity, assertActive: () => void): Promise<ConfidentialClientApplication> {
  try {
    const credential = await applicationCredential(input, assertActive);
    assertActive();
    const msal = await import("@azure/msal-node");
    assertActive();
    return new msal.ConfidentialClientApplication({
      auth: { clientId: identity.client_id, authority: identity.authority, ...credential },
      system: { loggerOptions: { loggerCallback: () => undefined, piiLoggingEnabled: false } },
    });
  } catch (error) {
    assertActive();
    if (error instanceof GatewayError) throw error;
    throw refusal(applicationConfig.errors.runtime_unavailable);
  }
}
