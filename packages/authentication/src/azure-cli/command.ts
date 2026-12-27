import { execFile } from "node:child_process";
import { GatewayError } from "@spotultra/gateway-core";
import { authenticationConfig } from "../config.js";
import { refusal } from "../errors.js";
import { fill } from "../text.js";
import type { AuthenticationIdentity, AuthenticationSettings } from "../types.js";
import { readToken, type AzureCliToken } from "./token.js";

const { azureCli, errors, files, patterns } = authenticationConfig;
const signInRequired = new RegExp(azureCli.sign_in_required.source, azureCli.sign_in_required.flags);
const microsoftCode = new RegExp(patterns.microsoft_code.source, patterns.microsoft_code.flags);

interface CommandResult {
  readonly missing: boolean;
  readonly failed: boolean;
  readonly output: string;
  readonly problem: string;
}

function run(settings: AuthenticationSettings["azure_cli"], command: readonly string[], args: readonly string[], signal: AbortSignal): Promise<CommandResult> {
  const [program, ...leading] = command;
  return new Promise((resolve) => {
    execFile(program!, [...leading, ...args], { encoding: files.encoding as BufferEncoding, maxBuffer: settings.max_output_bytes, windowsHide: true, signal }, (error, output, problem) => {
      const missing = error !== null && (error.code === files.missing_error || settings.missing_messages.some((text) => problem.includes(text)));
      resolve({ missing, failed: error !== null, output, problem });
    });
  });
}

function commandFailure(problem: string, identity: AuthenticationIdentity): GatewayError {
  const code = microsoftCode.exec(problem)?.[0];
  if (code === undefined && !signInRequired.test(problem)) return refusal(errors.azure_cli_failed);
  const failure = code === undefined ? "" : fill(errors.azure_cli_sign_in_required.failure, { code });
  const message = fill(errors.azure_cli_sign_in_required.message, { tenant: identity.tenantId, failure });
  return new GatewayError(errors.azure_cli_sign_in_required.code, message, code === undefined ? undefined : { microsoft_code: code });
}

export async function requestToken(settings: AuthenticationSettings["azure_cli"], identity: AuthenticationIdentity, scopes: readonly string[], signal: AbortSignal): Promise<AzureCliToken> {
  const args = azureCli.arguments.map((argument) => fill(argument, { scope: scopes.join(azureCli.scope_separator), tenant: identity.tenantId }));
  for (const command of settings.commands[process.platform] ?? settings.commands.default) {
    const result = await run(settings, command, args, signal);
    if (result.missing) continue;
    if (result.failed) throw commandFailure(result.problem, identity);
    return readToken(result.output, identity);
  }
  throw refusal(errors.azure_cli_missing);
}
