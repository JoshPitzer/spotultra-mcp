import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { GatewayError, isObject, type JsonObject, type UpstreamDefinition } from "@spotultra/gateway-core";
import { applicationPackage, missing, optionalProfile, readJson, readText, resourcePath, validated, validator, writePrivateJson } from "./files.js";
import { composeCatalog } from "./catalog.js";
import { dataRootFor } from "../data/setup.js";
import { lookupKinds, permissionApis, type PermissionApi } from "./permissions.js";
import { signInSettings } from "./sign-in.js";
import { fill } from "./text.js";
import { configurationConfig } from "./config.js";
import type { ApplicationConfiguration, ConfigurationOptions, CorpusSource, DataSource, InstructionSet, ListChoices, RuntimeSettings, TenantChange, UserProfile, ValueOption } from "./types.js";

const { errors, files: fileSettings, load } = configurationConfig;
const remoteRepositories = load.remote_repository_patterns.map((pattern) => new RegExp(pattern.source, pattern.flags));

function refusal(error: { readonly code: string; readonly message: string }): GatewayError {
  return new GatewayError(error.code, error.message);
}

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

export async function recordedDataRoot(configuration: ApplicationConfiguration): Promise<string | undefined> {
  return (await recordedDataHome(configuration.data_location_path, configuration.settings.profile_max_bytes)).root;
}

export function defaultStateHome(settings: RuntimeSettings): string | undefined {
  const platform = settings.storage.platforms[process.platform];
  if (!platform) return undefined;
  const base = platform.base === "home" ? homedir() : process.env[platform.environment ?? ""];
  return base ? resolve(base, ...platform.segments) : undefined;
}

export async function loadRuntimeSettings(entry: string): Promise<{ readonly root: string; readonly files: JsonObject; readonly identity: ApplicationConfiguration["identity"]; readonly settings: RuntimeSettings }> {
  const { root, manifest } = await applicationPackage(entry);
  const files = manifest.spotultra;
  if (typeof manifest.name !== "string" || typeof manifest.version !== "string" || !isObject(files)) {
    throw refusal(errors.resources_undeclared);
  }
  const runtimeValidator = validator(await readJson(resourcePath(root, files.runtime_schema)));
  return { root, files, identity: { name: manifest.name, version: manifest.version }, settings: validated<RuntimeSettings>(runtimeValidator, await readJson(resourcePath(root, files.runtime))) };
}

export async function loadSetupPermissions(root: string, files: JsonObject): Promise<unknown> {
  return readJson(resourcePath(root, files.setup_permissions));
}

async function loadSetupApis(root: string, files: JsonObject): Promise<readonly PermissionApi[]> {
  return permissionApis(await loadSetupPermissions(root, files));
}

function offeredLookupKinds(apis: readonly PermissionApi[], settings: RuntimeSettings): Readonly<Record<string, readonly string[]>> {
  return lookupKinds(apis, settings.directory_lookup.permissions);
}

export async function loadListChoices(root: string, files: JsonObject, settings: RuntimeSettings): Promise<ListChoices> {
  return { directory_lookup: Object.keys(offeredLookupKinds(await loadSetupApis(root, files), settings)) };
}

export async function checkClientId(root: string, files: JsonObject, clientId: string): Promise<void> {
  const profileValidator = validator(await readJson(resourcePath(root, files.profile_schema)));
  if (!profileValidator({ authentication: { client_id: clientId } })) throw new GatewayError(errors.sign_in_invalid.code, fill(errors.sign_in_invalid.message, { field: "client_id" satisfies ValueOption }));
}

export async function loadPublishedPermissions(root: string, files: JsonObject): Promise<unknown> {
  return readJson(resourcePath(root, files.published_permissions));
}

export async function loadInstructionSet(root: string, files: JsonObject, index_file: unknown): Promise<InstructionSet> {
  const indexPath = resourcePath(root, index_file);
  const index = validated<{ topics: { name: string; description: string; related?: string[] }[] }>(validator(await readJson(resourcePath(root, files.instructions_schema))), await readJson(indexPath));
  const directory = dirname(indexPath);
  const names = new Set(index.topics.map((entry) => entry.name));
  if (names.size !== index.topics.length) throw refusal(errors.topics_repeated);
  for (const name of names) {
    const cut = name.lastIndexOf(load.topic_separator);
    if (cut !== -1 && !names.has(name.slice(0, cut))) throw refusal(errors.topic_without_parent);
  }
  if (index.topics.some((entry) => entry.related?.some((name) => !names.has(name) || name === entry.name))) throw refusal(errors.related_unknown);
  return {
    content: await readText(resourcePath(directory, `${basename(indexPath, extname(indexPath))}${load.page_extension}`)),
    topics: await Promise.all(index.topics.map(async (entry) => ({ name: entry.name, description: entry.description, related: entry.related ?? [], content: await readText(resourcePath(directory, `${entry.name}${load.page_extension}`)) }))),
  };
}

export async function loadConfiguration(entry: string, options: ConfigurationOptions = {}): Promise<ApplicationConfiguration> {
  const { root, files, identity, settings } = await loadRuntimeSettings(entry);
  const environment = settings.environment;
  const homeOverride = options.home ?? process.env[environment.home];
  let home: string;
  if (homeOverride) home = resolve(homeOverride);
  else {
    if (!settings.storage.platforms[process.platform]) throw refusal(errors.platform_unsupported);
    const platformHome = defaultStateHome(settings);
    if (platformHome === undefined) throw refusal(errors.storage_unavailable);
    home = platformHome;
  }
  const profileOverride = options.profile ?? (process.env[environment.profile] || undefined);
  const profilePath = resolve(profileOverride ?? resolve(home, settings.storage.profile_file));
  const profileValidator = validator(await readJson(resourcePath(root, files.profile_schema)));
  const profile = validated<UserProfile>(profileValidator, await optionalProfile(profilePath, settings.profile_max_bytes));
  const upstreamValidator = validator(await readJson(resourcePath(root, files.upstreams_schema)));
  const shipped = validated<{ upstreams: UpstreamDefinition[] }>(upstreamValidator, await readJson(resourcePath(root, files.catalog)));
  const extra = { upstreams: profile.additional_servers ?? [] };
  validated(upstreamValidator, extra);
  const apis = await loadSetupApis(root, files);
  const lookupKindsOffered = offeredLookupKinds(apis, settings);
  const chosenLookup = options.directory_lookup;
  const authentication = {
    ...profile.authentication,
    ...(process.env[environment.tenant_id] ? { tenant_id: process.env[environment.tenant_id] } : {}),
    ...(process.env[environment.client_id] ? { client_id: process.env[environment.client_id] } : {}),
    ...(options.tenant_id ? { tenant_id: options.tenant_id } : {}),
    ...(options.client_id ? { client_id: options.client_id } : {}),
    ...(chosenLookup === undefined ? {} : { directory_lookup: chosenLookup }),
    mode: options.auth_mode ?? process.env[environment.auth_mode] ?? profile.authentication?.mode ?? settings.default_auth_mode,
  };
  if (!profileValidator({ authentication })) {
    const field = profileValidator.errors?.[0]?.instancePath.split(load.pointer_separator).at(-1) ?? "";
    throw new GatewayError(errors.sign_in_invalid.code, fill(errors.sign_in_invalid.message, { field }));
  }
  const signIn = signInSettings(settings, authentication.mode as ApplicationConfiguration["authentication"]["mode"], apis, authentication.directory_lookup ?? []);
  const toolSchema = await readJson(resourcePath(root, files.tool_schema));
  if (!isObject(toolSchema)) throw refusal(errors.tool_schema_invalid);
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
  const configuredRoot = chosen && dataSource !== "record" ? dataRootFor(chosen, settings.data) : chosen;
  const dataHome = configuredRoot === undefined ? undefined : await realpath(configuredRoot).catch(() => configuredRoot);
  const fromPackage = dataHome === undefined ? undefined : relative(root, dataHome);
  if (fromPackage !== undefined && (fromPackage === "" || (!fromPackage.startsWith(`${fileSettings.parent_segment}${sep}`) && fromPackage !== fileSettings.parent_segment && !isAbsolute(fromPackage)))) throw refusal(errors.data_directory_inside);
  const explicitCorpus: readonly [string | undefined, CorpusSource][] = [[options.corpus_root, "option"], [process.env[environment.corpus_root], "environment"], [profile.corpus_root, "profile"]];
  const chosenCorpus = explicitCorpus.find(([value]) => value);
  const corpusRoot = chosenCorpus === undefined ? (dataHome === undefined ? undefined : join(dataHome, settings.data.corpus_directory)) : resolve(expandHome(chosenCorpus[0]!, settings.cli.home_shorthand));
  const corpusSource: CorpusSource | undefined = chosenCorpus === undefined ? (dataHome === undefined ? undefined : "installed") : chosenCorpus[1];
  const explicitRepository = options.corpus_repository || process.env[environment.corpus_repository] || profile.corpus_repository || undefined;
  const repositoryValue = explicitRepository ?? (settings.corpus.repository || undefined);
  const corpusRepository = repositoryValue === undefined || remoteRepositories.some((pattern) => pattern.test(repositoryValue))
    ? repositoryValue : resolve(expandHome(repositoryValue, settings.cli.home_shorthand));
  return {
    package_root: root,
    entry_path: fileURLToPath(entry),
    identity,
    settings,
    profile,
    profile_path: profilePath,
    profile_explicit: profileOverride !== undefined,
    home,
    home_explicit: Boolean(homeOverride),
    ...(dataHome === undefined ? {} : { data_home: dataHome }),
    ...(dataSource === undefined ? {} : { data_source: dataSource }),
    data_location_invalid: dataLocationInvalid,
    data_location_path: dataLocationPath,
    ...(corpusRoot === undefined ? {} : { corpus_root: corpusRoot }),
    ...(corpusSource === undefined ? {} : { corpus_source: corpusSource }),
    ...(corpusRepository === undefined ? {} : { corpus_repository: corpusRepository }),
    corpus_repository_explicit: explicitRepository !== undefined,
    ...(options.corpus_ref === undefined ? {} : { corpus_ref: options.corpus_ref }),
    tool_schema: toolSchema as JsonObject,
    instructions: await loadInstructionSet(root, files, files.instructions),
    definitions: composeCatalog(shipped.upstreams, profile, settings),
    authentication: authentication as ApplicationConfiguration["authentication"],
    sign_in: signIn,
    lookup_kinds: lookupKindsOffered,
    permission_apis: apis,
    ...(profile.application_authentication === undefined ? {} : { application_authentication: profile.application_authentication }),
  };
}

export async function saveDataLocation(configuration: ApplicationConfiguration, dataRoot: string): Promise<void> {
  await writePrivateJson(configuration.data_location_path, { data_root: dataRoot });
}

async function updateProfile(configuration: ApplicationConfiguration, change: (current: UserProfile) => UserProfile): Promise<UserProfile> {
  const files = await readJson(resolve(configuration.package_root, fileSettings.manifest_file));
  if (!isObject(files)) throw refusal(errors.package_metadata_invalid);
  const resources = files.spotultra;
  if (!isObject(resources)) throw refusal(errors.resource_metadata_invalid);
  const validate = validator(await readJson(resourcePath(configuration.package_root, resources.profile_schema)));
  const current = validated<UserProfile>(validate, await optionalProfile(configuration.profile_path, configuration.settings.profile_max_bytes));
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
