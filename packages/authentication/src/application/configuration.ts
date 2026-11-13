import { isAbsolute } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import type { ApplicationAuthenticationConfiguration, ApplicationAuthenticationContext, ApplicationAuthenticationInput } from "./types.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const environmentName = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export interface ApplicationIdentity extends ApplicationAuthenticationContext {
  readonly authority: string;
}

function invalid(): never {
  throw new GatewayError("application_auth_configuration_invalid", "Configure a tenant, application identifier, and one application credential reference.");
}

export function applicationIdentity(input: ApplicationAuthenticationInput): ApplicationIdentity | undefined {
  const configuration = input.configuration;
  if (configuration === undefined) return undefined;
  if (!uuid.test(configuration.tenant_id) || !uuid.test(configuration.client_id)) invalid();
  const secret = configuration.client_secret_env !== undefined;
  const certificate = configuration.certificate !== undefined;
  if (secret === certificate) invalid();
  if (secret && !environmentName.test(configuration.client_secret_env!)) invalid();
  if (certificate) {
    const value = configuration.certificate!;
    if (!isAbsolute(value.private_key_file) || /[\u0000-\u001f\u007f]/u.test(value.private_key_file)
      || !/^[0-9a-f]{64}$/iu.test(value.thumbprint_sha256)
      || value.passphrase_env !== undefined && !environmentName.test(value.passphrase_env)) invalid();
  }
  const maximum = input.settings.application?.credential_max_bytes;
  if (!Number.isSafeInteger(maximum) || maximum === undefined || maximum < 1) invalid();
  let origin: URL;
  try { origin = new URL(input.settings.authority_origin); }
  catch { invalid(); }
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) invalid();
  return Object.freeze({
    tenant_id: configuration.tenant_id.toLowerCase(),
    client_id: configuration.client_id.toLowerCase(),
    authority: new URL(configuration.tenant_id.toLowerCase(), origin).href,
  });
}

export function requireApplicationConfiguration(input: ApplicationAuthenticationInput): ApplicationAuthenticationConfiguration {
  if (!input.configuration) {
    throw new GatewayError("application_auth_configuration_required", "This operation requires a configured application identity; a selected user identity cannot substitute for it.");
  }
  return input.configuration;
}

export function applicationScopes(input: ApplicationAuthenticationInput, resource: string): string[] {
  const scopes = Object.hasOwn(input.settings.resources, resource) ? input.settings.resources[resource]?.scopes : undefined;
  if (!scopes?.length || scopes.some((scope) => typeof scope !== "string" || !scope)) {
    throw new GatewayError("application_auth_resource_unknown", "The requested application authentication resource is not configured.");
  }
  return [...scopes];
}
