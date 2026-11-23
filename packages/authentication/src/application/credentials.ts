import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createPrivateKey, type PrivateKeyExportOptions, type PrivateKeyExportType, type PrivateKeyInput } from "node:crypto";
import type { Configuration } from "@azure/msal-node";
import { GatewayError } from "@spotultra/gateway-core";
import { authenticationConfig } from "../config.js";
import { refusal } from "../errors.js";
import { applicationConfig } from "./config.js";
import type { ApplicationAuthenticationInput } from "./types.js";
import { requireApplicationConfiguration } from "./configuration.js";

const rules = applicationConfig.credentials;

function unavailable(): never {
  throw refusal(applicationConfig.errors.credential_unavailable);
}

function environmentCredential(name: string, maximum: number): string {
  const value = process.env[name];
  if (!value || Buffer.byteLength(value) > maximum || value.includes(rules.forbidden_character)) unavailable();
  return value;
}

export async function applicationCredential(input: ApplicationAuthenticationInput, assertActive: () => void): Promise<Pick<Configuration["auth"], "clientSecret" | "clientCertificate">> {
  const configuration = requireApplicationConfiguration(input);
  const maximum = input.settings.application.credential_max_bytes;
  assertActive();
  if (configuration.client_secret_env !== undefined) {
    return { clientSecret: environmentCredential(configuration.client_secret_env, maximum) };
  }
  const certificate = configuration.certificate;
  if (!certificate) unavailable();
  let handle;
  let bytes: Buffer | undefined;
  try {
    handle = await open(certificate.private_key_file, constants.O_RDONLY | constants.O_NOFOLLOW);
    assertActive();
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maximum) unavailable();
    if (process.platform !== authenticationConfig.platforms.names.windows && (stat.mode & rules.private_mode_mask) !== 0) unavailable();
    bytes = await handle.readFile();
    assertActive();
    if (bytes.byteLength > maximum) unavailable();
    const passphrase = certificate.passphrase_env === undefined ? undefined : environmentCredential(certificate.passphrase_env, maximum);
    const key = createPrivateKey({ key: bytes, format: rules.key_format as PrivateKeyInput["format"], ...(passphrase === undefined ? {} : { passphrase }) });
    if (key.asymmetricKeyType !== rules.key_type) unavailable();
    const privateKey = key.export({ type: rules.export_type as PrivateKeyExportType, format: rules.export_format as PrivateKeyExportOptions["format"] }).toString();
    assertActive();
    return { clientCertificate: { thumbprintSha256: certificate.thumbprint_sha256.toUpperCase(), privateKey } };
  } catch (error) {
    assertActive();
    if (error instanceof GatewayError) throw error;
    return unavailable();
  } finally {
    bytes?.fill(0);
    await handle?.close();
  }
}
