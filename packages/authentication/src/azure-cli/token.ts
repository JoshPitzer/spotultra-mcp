import { GatewayError, isObject } from "@spotultra/gateway-core";
import { authenticationConfig } from "../config.js";
import { refusal } from "../errors.js";
import type { AccountSelection, AuthenticationIdentity } from "../types.js";

const { azureCli, errors } = authenticationConfig;

export interface AzureCliToken {
  readonly value: string;
  readonly expiresAt: number;
  readonly scopes: readonly string[];
  readonly selection: AccountSelection;
}

interface AzureCliReply {
  readonly accessToken?: unknown;
}

interface Claims {
  readonly tid?: unknown;
  readonly oid?: unknown;
  readonly exp?: unknown;
  readonly scp?: unknown;
  readonly upn?: unknown;
  readonly unique_name?: unknown;
  readonly preferred_username?: unknown;
}

function parsed(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (!isObject(value)) throw refusal(errors.azure_cli_reply_invalid);
  return value;
}

function claimsOf(token: string): Claims {
  const payload = token.split(azureCli.token_separator)[azureCli.token_payload] ?? "";
  return parsed(Buffer.from(payload, azureCli.token_encoding as BufferEncoding).toString(authenticationConfig.files.encoding as BufferEncoding));
}

export function readToken(output: string, identity: AuthenticationIdentity): AzureCliToken {
  try {
    const { accessToken } = parsed(output) as AzureCliReply;
    if (typeof accessToken !== "string") throw refusal(errors.azure_cli_reply_invalid);
    const { tid, oid, exp, scp, upn, unique_name, preferred_username } = claimsOf(accessToken);
    if (typeof tid !== "string" || typeof oid !== "string" || typeof exp !== "number") throw refusal(errors.azure_cli_reply_invalid);
    if (tid.toLowerCase() !== identity.tenantId) throw refusal(errors.tenant_mismatch);
    if (typeof scp !== "string") throw refusal(errors.azure_cli_user_required);
    const username = [upn, unique_name, preferred_username].find((name) => typeof name === "string") ?? "";
    return {
      value: accessToken,
      expiresAt: exp * azureCli.second_ms,
      scopes: scp.split(azureCli.scope_separator).filter(Boolean),
      selection: {
        homeAccountId: [oid, tid].join(azureCli.account_separator).toLowerCase(),
        tenantId: identity.tenantId,
        clientId: identity.clientId,
        authority: identity.authority,
        username: String(username),
      },
    };
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw refusal(errors.azure_cli_reply_invalid);
  }
}
