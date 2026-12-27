import { isAbsolute } from "node:path";
import { authenticationConfig } from "../config.js";
import { refusal } from "../errors.js";
import { applicationConfig } from "./config.js";
import type { ApplicationAuthenticationConfiguration, ApplicationAuthenticationContext, ApplicationAuthenticationInput } from "./types.js";

const { errors, patterns } = applicationConfig;
const authority = authenticationConfig.authority;
const uuid = new RegExp(authenticationConfig.patterns.uuid.source, authenticationConfig.patterns.uuid.flags);
const controlCharacters = new RegExp(patterns.control_characters.source, patterns.control_characters.flags);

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
  const certificate = configuration.certificate !== undefined;
  if (certificate) {
    const value = configuration.certificate!;
    if (!isAbsolute(value.private_key_file) || controlCharacters.test(value.private_key_file)) invalid();
  }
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
