import { resolve } from "node:path";
import type { ValidateFunction } from "ajv";
import { GatewayError, isObject } from "@spotultra/gateway-core";
import { optionalProfile, readJson, writePrivateJson } from "./json.js";
import { resourcePath } from "./resources.js";
import { validated, validator } from "./schema.js";
import { configurationConfig } from "./config.js";
import type { ApplicationConfiguration, TenantChange, UserProfile } from "./types.js";

const { errors, files: fileSettings } = configurationConfig;

function refusal(error: { readonly code: string; readonly message: string }): GatewayError {
  return new GatewayError(error.code, error.message);
}

export async function readProfile(path: string, maxBytes: number, validate: ValidateFunction): Promise<UserProfile> {
  return validated<UserProfile>(validate, await optionalProfile(path, maxBytes));
}

async function updateProfile(configuration: ApplicationConfiguration, change: (current: UserProfile) => UserProfile): Promise<UserProfile> {
  const files = await readJson(resolve(configuration.package_root, fileSettings.manifest_file));
  if (!isObject(files)) throw refusal(errors.package_metadata_invalid);
  const resources = files.spotultra;
  if (!isObject(resources)) throw refusal(errors.resource_metadata_invalid);
  const validate = validator(await readJson(resourcePath(configuration.package_root, resources.profile_schema)));
  const current = await readProfile(configuration.profile_path, configuration.settings.profile_max_bytes, validate);
  const updated = change(current);
  validated(validate, updated);
  await writePrivateJson(configuration.profile_path, updated);
  return current;
}

export async function saveAuthenticationProfile(configuration: ApplicationConfiguration): Promise<void> {
  await updateProfile(configuration, (current) => ({ ...current, authentication: configuration.authentication }));
}

function movedFrom(authentication: UserProfile["authentication"], tenantId: string): boolean {
  return authentication?.tenant_id !== undefined && authentication.tenant_id.toLowerCase() !== tenantId.toLowerCase();
}

export async function saveTenant(configuration: ApplicationConfiguration, tenantId: string): Promise<TenantChange> {
  const current = await updateProfile(configuration, (profile) => {
    const { client_id: clientId, ...authentication } = profile.authentication ?? {};
    const kept = clientId === undefined || movedFrom(profile.authentication, tenantId) ? {} : { client_id: clientId };
    return { ...profile, authentication: { ...authentication, ...kept, tenant_id: tenantId } };
  });
  const previous = current.authentication;
  if (previous?.tenant_id === undefined || !movedFrom(previous, tenantId)) return {};
  return { previous_tenant_id: previous.tenant_id, ...(previous.client_id === undefined ? {} : { removed_client_id: previous.client_id }) };
}
