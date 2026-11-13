import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { GatewayError, isObject, type JsonObject, type UpstreamDefinition } from "@spotultra/gateway-core";
import { applicationPackage, missing, optionalProfile, readJson, resourcePath, validated, validator, writePrivateJson } from "./files.js";
import { composeCatalog } from "./catalog.js";
import { dataRootFor } from "../data/setup.js";
import type { ApplicationConfiguration, ConfigurationOptions, DataSource, RuntimeSettings, UserProfile } from "./types.js";

async function recordedDataHome(path: string, maxBytes: number): Promise<{ readonly root?: string; readonly invalid: boolean }> {
  let recorded: unknown;
  try { recorded = await readJson(path, maxBytes); }
  catch (error) { return { invalid: !missing(error) }; }
  const root = isObject(recorded) ? recorded.data_root : undefined;
  return typeof root === "string" && isAbsolute(root) ? { root, invalid: false } : { invalid: true };
}

function expandHome(value: string, shorthand: string): string {
  if (value === shorthand) return homedir();
  if (value.startsWith(`${shorthand}${sep}`)) return join(homedir(), value.slice(shorthand.length + sep.length));
  return value;
}

export async function loadRuntimeSettings(entry: string): Promise<{ readonly root: string; readonly manifest: JsonObject; readonly identity: ApplicationConfiguration["identity"]; readonly settings: RuntimeSettings }> {
  const { root, manifest } = await applicationPackage(entry);
  if (typeof manifest.name !== "string" || typeof manifest.version !== "string" || !isObject(manifest.spotultra)) {
    throw new GatewayError("package_invalid", "Application metadata is missing its resource declarations.");
  }
  const runtimeValidator = validator(await readJson(resourcePath(root, manifest.spotultra.runtime_schema)));
  return { root, manifest, identity: { name: manifest.name, version: manifest.version }, settings: validated<RuntimeSettings>(runtimeValidator, await readJson(resourcePath(root, manifest.spotultra.runtime))) };
}

export async function loadConfiguration(entry: string, options: ConfigurationOptions = {}): Promise<ApplicationConfiguration> {
  const { root, manifest, identity, settings } = await loadRuntimeSettings(entry);
  const files = manifest.spotultra as JsonObject;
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
  const fromEnvironment = process.env[environment.data_home];
  let chosen: string | undefined;
  let dataSource: DataSource | undefined;
  let dataLocationInvalid = false;
  if (options.data_home) {
    chosen = expandHome(options.data_home, settings.cli.home_shorthand);
    dataSource = "option";
  } else if (fromEnvironment) {
    chosen = expandHome(fromEnvironment, settings.cli.home_shorthand);
    dataSource = "environment";
  } else {
    const recorded = await recordedDataHome(dataLocationPath, settings.profile_max_bytes);
    dataLocationInvalid = recorded.invalid;
    if (recorded.root !== undefined) {
      chosen = recorded.root;
      dataSource = "record";
    }
  }
  const dataHome = chosen ? dataRootFor(chosen, settings.data) : undefined;
  const fromPackage = dataHome === undefined ? undefined : relative(root, dataHome);
  if (fromPackage !== undefined && (fromPackage === "" || (!fromPackage.startsWith(`..${sep}`) && fromPackage !== ".." && !isAbsolute(fromPackage)))) throw new GatewayError("data_directory_invalid", "The data directory must be outside the installed application.");
  const corpusRoot = options.corpus_root || process.env[environment.corpus_root] || profile.corpus_root;
  return {
    package_root: root,
    identity,
    settings,
    profile,
    profile_path: profilePath,
    home,
    ...(dataHome === undefined ? {} : { data_home: dataHome }),
    ...(dataSource === undefined ? {} : { data_source: dataSource }),
    data_location_invalid: dataLocationInvalid,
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
