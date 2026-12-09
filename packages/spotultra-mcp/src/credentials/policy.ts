import type { ApplicationConfiguration } from "../configuration/types.js";

export function permissionName(configuration: ApplicationConfiguration, scope: string): string {
  return scope.slice(scope.lastIndexOf(configuration.settings.directory_lookup.scope_separator) + 1).toLowerCase();
}

export function lookupScopes(configuration: ApplicationConfiguration, recorded: readonly string[] | undefined): readonly string[] {
  if (configuration.sign_in.settings.resources[configuration.settings.directory_lookup.resource] === undefined) return [];
  const chosen = new Set((configuration.authentication.directory_lookup ?? []).flatMap((kind) => configuration.lookup_kinds[kind] ?? []).map((scope) => scope.toLowerCase()));
  return (recorded ?? []).filter((scope) => chosen.has(permissionName(configuration, scope)));
}
