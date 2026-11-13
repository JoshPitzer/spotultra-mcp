import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { GatewayError, isObject, type JsonObject, type UpstreamDefinition } from "@spotultra/gateway-core";
import { applicationPackage, optionalProfile, readJson, resourcePath, validated, validator, writePrivateJson } from "./files.js";
import { composeCatalog } from "./catalog.js";
import { dataRootFor } from "../data/setup.js";
import type { ApplicationConfiguration, ConfigurationOptions, RuntimeSettings, UserProfile } from "./types.js";

function invalidDataLocation(): never {
  throw new GatewayError("data_location_invalid", "The recorded spotultra-data location is invalid. Run spotultra-mcp setup --data-home <path> again.");
}

async function recordedDataHome(path: string, maxBytes: number): Promise<string | undefined> {
  const recorded = await optionalProfile(path, maxBytes);
  if (!isObject(recorded)) invalidDataLocation();
  if (Object.keys(recorded).length === 0) return undefined;
  const root = recorded.data_root;
  if (typeof root !== "string" || !isAbsolute(root)) invalidDataLocation();
  return root;
}

export async function loadConfiguration(entry: string, options: ConfigurationOptions = {}): Promise<ApplicationConfiguration> {
  const { root, manifest } = await applicationPackage(entry);
  if (typeof manifest.name !== "string" || typeof manifest.version !== "string" || !isObject(manifest.spotultra)) {
    throw new GatewayError("package_invalid", "Application metadata is missing its resource declarations.");
  }
  const files = manifest.spotultra;
  const runtimeValidator = validator(await readJson(resourcePath(root, files.runtime_schema)));
  const settings = validated<RuntimeSettings>(runtimeValidator, await readJson(resourcePath(root, files.runtime)));
  const environment = settings.environment;
  const platform = settings.storage.platforms[process.platform];
  const homeOverride = options.home ?? process.env[environment.home];
  let home: string;
  if (homeOverride) home = resolve(homeOverride);
  else {
    if (!platform) throw new GatewayError("platform_unsupported", "This platform has no configured protected-storage layout.");
    const base = platform.base === "home" ? homedir() : process.env[platform.environment ?? ""];
    if (!base) throw new GatewayError("storage_unavailable", "The platform user-data directory is unavailable.");
    home = resolve(base, ...platform.segments);
  }
  const profilePath = resolve(options.profile ?? process.env[environment.profile] ?? resolve(home, settings.storage.profile_file));
  const profileValidator = validator(await readJson(resourcePath(root, files.profile_schema)));
  const profile = validated<UserProfile>(profileValidator, await optionalProfile(profilePath, settings.profile_max_bytes));
  const upstreamValidator = validator(await readJson(resourcePath(root, files.upstreams_schema)));
  const shipped = validated<{ upstreams: UpstreamDefinition[] }>(upstreamValidator, await readJson(resourcePath(root, files.catalog)));
  const extra = { schema_version: settings.schema_version, upstreams: profile.additional_servers ?? [] };
  validated(upstreamValidator, extra);
  const authentication = {
    ...profile.authentication,
    ...(process.env[environment.tenant_id] ? { tenant_id: process.env[environment.tenant_id] } : {}),
    ...(process.env[environment.client_id] ? { client_id: process.env[environment.client_id] } : {}),
    ...(options.tenant_id ? { tenant_id: options.tenant_id } : {}),
    ...(options.client_id ? { client_id: options.client_id } : {}),
    mode: options.auth_mode ?? process.env[environment.auth_mode] ?? profile.authentication?.mode ?? settings.default_auth_mode,
  };
  validated(profileValidator, { authentication });
  const toolSchema = await readJson(resourcePath(root, files.tool_schema));
  if (!isObject(toolSchema)) throw new GatewayError("schema_invalid", "The gateway tool schema is invalid.");
  const dataLocationPath = resolve(home, settings.storage.data_location_file);
  const chosen = options.data_home || process.env[environment.data_home] || await recordedDataHome(dataLocationPath, settings.profile_max_bytes);
  const dataHome = chosen ? dataRootFor(chosen, settings.data) : undefined;
  const fromPackage = dataHome === undefined ? undefined : relative(root, dataHome);
  if (fromPackage !== undefined && (fromPackage === "" || (!fromPackage.startsWith(`..${sep}`) && fromPackage !== ".." && !isAbsolute(fromPackage)))) throw new GatewayError("data_directory_invalid", "The data directory must be outside the installed application.");
  const corpusRoot = options.corpus_root || process.env[environment.corpus_root] || profile.corpus_root;
  return {
    package_root: root,
    identity: { name: manifest.name, version: manifest.version },
    settings,
    profile,
    profile_path: profilePath,
    home,
    ...(dataHome === undefined ? {} : { data_home: dataHome }),
    data_location_path: dataLocationPath,
    ...(corpusRoot ? { corpus_root: resolve(corpusRoot) } : {}),
    tool_schema: toolSchema as JsonObject,
    definitions: composeCatalog(shipped.upstreams, profile, settings),
    authentication: authentication as ApplicationConfiguration["authentication"],
    ...(profile.application_authentication === undefined ? {} : { application_authentication: profile.application_authentication }),
  };
}

export async function saveDataLocation(configuration: ApplicationConfiguration, dataRoot: string): Promise<void> {
  await writePrivateJson(configuration.data_location_path, { data_root: dataRoot });
}

export async function saveAuthenticationProfile(configuration: ApplicationConfiguration): Promise<void> {
  const files = await readJson(resolve(configuration.package_root, "package.json"));
  if (!isObject(files)) throw new GatewayError("package_invalid", "Application package metadata is invalid.");
  const resources = files.spotultra;
  if (!isObject(resources)) throw new GatewayError("package_invalid", "Application resource metadata is invalid.");
  const validate = validator(await readJson(resourcePath(configuration.package_root, resources.profile_schema)));
  const current = validated<UserProfile>(validate, await optionalProfile(configuration.profile_path, configuration.settings.profile_max_bytes));
  const updated = { ...current, authentication: configuration.authentication };
  validated(validate, updated);
  await writePrivateJson(configuration.profile_path, updated);
}
