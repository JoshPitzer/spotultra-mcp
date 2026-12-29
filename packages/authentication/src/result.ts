import type { AuthenticationResult } from "@azure/msal-node";
import { refusal } from "@spotultra/gateway-core";
import { authenticationConfig } from "./config.js";
import type { AccountSelection, AuthenticationIdentity } from "./types.js";

const { errors } = authenticationConfig;

export function checkResult(result: AuthenticationResult, identity: AuthenticationIdentity, expectedAccount?: string): AccountSelection {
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
