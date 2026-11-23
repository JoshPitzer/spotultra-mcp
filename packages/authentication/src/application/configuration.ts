import { isAbsolute } from "node:path";
import { authenticationConfig } from "../config.js";
import { refusal } from "../errors.js";
import { applicationConfig } from "./config.js";
import type { ApplicationAuthenticationConfiguration, ApplicationAuthenticationContext, ApplicationAuthenticationInput } from "./types.js";

const { errors, patterns } = applicationConfig;
const authority = authenticationConfig.authority;
const uuid = new RegExp(authenticationConfig.patterns.uuid.source, authenticationConfig.patterns.uuid.flags);
const environmentName = new RegExp(patterns.environment_name.source, patterns.environment_name.flags);
const controlCharacters = new RegExp(patterns.control_characters.source, patterns.control_characters.flags);
const thumbprint = new RegExp(patterns.thumbprint.source, patterns.thumbprint.flags);

export interface ApplicationIdentity extends ApplicationAuthenticationContext {
  readonly authority: string;
}

function invalid(): never {
  throw refusal(errors.configuration_invalid);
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
    if (!isAbsolute(value.private_key_file) || controlCharacters.test(value.private_key_file)
      || !thumbprint.test(value.thumbprint_sha256)
      || value.passphrase_env !== undefined && !environmentName.test(value.passphrase_env)) invalid();
  }
  const maximum = input.settings.application?.credential_max_bytes;
  if (!Number.isSafeInteger(maximum) || maximum === undefined || maximum < 1) invalid();
  let origin: URL;
  try { origin = new URL(input.settings.authority_origin); }
  catch { invalid(); }
  if (origin.protocol !== authority.protocol || origin.username || origin.password || origin.pathname !== authority.root_path || origin.search || origin.hash) invalid();
  return Object.freeze({
    tenant_id: configuration.tenant_id.toLowerCase(),
    client_id: configuration.client_id.toLowerCase(),
    authority: new URL(configuration.tenant_id.toLowerCase(), origin).href,
  });
}

export function requireApplicationConfiguration(input: ApplicationAuthenticationInput): ApplicationAuthenticationConfiguration {
  if (!input.configuration) {
    throw refusal(errors.configuration_required);
  }
  return input.configuration;
}

export function applicationScopes(input: ApplicationAuthenticationInput, resource: string): string[] {
  const scopes = Object.hasOwn(input.settings.resources, resource) ? input.settings.resources[resource]?.scopes : undefined;
  if (!scopes?.length || scopes.some((scope) => typeof scope !== "string" || !scope)) {
    throw refusal(errors.resource_unknown);
  }
  return [...scopes];
}
